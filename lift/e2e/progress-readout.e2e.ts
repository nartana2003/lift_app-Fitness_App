import { test, expect, type Page } from "@playwright/test";

// The Progress chart readout shows the current week (the last point) by default
// for Volume, Workouts and Duration, never the total for the range. Clicking
// another point shows that week, and the selection stays after the pointer leaves.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const WEEK = /\d+ \w{3,4} - \d+ \w{3,4}/;

async function seed(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift")))
    .toBe(true);

  await page.evaluate(async (bench) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    // Anchor on the start of the current week (local midnight, Monday: the default
    // week start in a fresh browser) so each workout lands in a known week on any day.
    const weekStart = 1;
    const anchor = new Date();
    anchor.setHours(0, 0, 0, 0);
    anchor.setDate(anchor.getDate() - ((anchor.getDay() - weekStart + 7) % 7));
    const at = (days: number) => {
      const d = new Date(anchor);
      d.setDate(d.getDate() + days);
      d.setHours(12);
      return d;
    };
    // This week: 3 x 8 x 50 kg = 1.2k kg, 40 min. Two weeks ago: 3 x 8 x 100 kg = 2.4k kg.
    const workouts = [
      { id: "e2e-readout-now", start: at(0), weight: 50 },
      { id: "e2e-readout-old", start: at(-14), weight: 100 },
    ];
    for (const w of workouts) {
      tx.objectStore("workouts").put({
        id: w.id,
        started_at: w.start.toISOString(),
        ended_at: new Date(w.start.getTime() + 40 * 60e3).toISOString(),
        notes: null,
        routine_id: null,
      });
      tx.objectStore("workout_exercises").put({ id: `${w.id}-we`, workout_id: w.id, exercise_id: bench, position: 0 });
      for (let i = 0; i < 3; i++)
        tx.objectStore("sets").put({
          id: `${w.id}-s${i}`,
          workout_exercise_id: `${w.id}-we`,
          set_no: i + 1,
          reps: 8,
          weight: w.weight,
          is_warmup: false,
          rir: null,
          completed_at: w.start.toISOString(),
        });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, BENCH);

  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
}

// The point two weeks before the current week: the last point is this week,
// so it is third from the end on any range.
const twoWeeksAgo = (page: Page) => page.locator(".recharts-area-dot").nth(-3);

async function clickTwoWeeksAgo(page: Page) {
  const box = await twoWeeksAgo(page).boundingBox();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
}

async function run(page: Page) {
  await seed(page);
  const readout = page.getByTestId("chart-readout");
  const label = readout.locator("p").first();
  const value = readout.locator("p").nth(1);
  const selectedDot = page.locator(".recharts-reference-dot");

  // Default: the current week, not the range total (3.6k kg).
  await expect(label).toHaveText(WEEK);
  await expect(value).toHaveText("1.2k kg");
  const thisWeek = await label.textContent();
  await expect(selectedDot).toHaveCount(1);

  // Click the week two weeks before this one.
  await clickTwoWeeksAgo(page);
  await expect(value).toHaveText("2.4k kg");
  await expect(label).not.toHaveText(thisWeek!);
  const picked = await label.textContent();

  // Pointer leaves the chart: the picked week stays.
  await page.mouse.move(1, 1);
  await expect(value).toHaveText("2.4k kg");
  await expect(label).toHaveText(picked!);
  await expect(selectedDot).toHaveCount(1);
  const dotBox = await selectedDot.boundingBox();
  const pointBox = await twoWeeksAgo(page).boundingBox();
  expect(Math.abs(dotBox!.x + dotBox!.width / 2 - (pointBox!.x + pointBox!.width / 2))).toBeLessThan(3);

  // Switching metric goes back to the current week.
  await page.getByRole("button", { name: "Duration", exact: true }).click();
  await expect(label).toHaveText(thisWeek!);
  await expect(value).toHaveText("40m");

  await page.getByRole("button", { name: "Workouts", exact: true }).click();
  await expect(label).toHaveText(thisWeek!);
  await expect(value).toHaveText("1");

  // Switching range goes back to the current week too.
  await clickTwoWeeksAgo(page);
  await expect(label).toHaveText(picked!);
  await page.locator("select").first().selectOption("3m");
  await expect(label).toHaveText(thisWeek!);
  await expect(value).toHaveText("1");
}

test.describe("Progress chart readout at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("defaults to the current week and keeps a clicked week", async ({ page }) => {
    await run(page);
  });
});

test.describe("Progress chart readout on desktop", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test("defaults to the current week and keeps a clicked week", async ({ page }) => {
    await run(page);
  });
});
