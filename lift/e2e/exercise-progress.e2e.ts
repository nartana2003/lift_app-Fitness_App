import { test, expect, type Locator, type Page } from "@playwright/test";

// The exercise progress sheet, opened from the exercise page (View progress) and from
// Progress > Exercises: weighted exercises get Est. Strength, Weight and Volume; bodyweight
// ones are reps only with no switch; both start on 3 months.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const PULLUPS = "Pullups";

/** Logs sessions straight into IndexedDB: per exercise, [daysAgo, [reps, weight, warmup?][]]. */
async function seed(page: Page, logs: { id: string; sessions: [number, [number, number, boolean?][]][] }[]) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(async (logs) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    for (const { id, sessions } of logs)
      sessions.forEach(([days, sets], n) => {
        const at = new Date(Date.now() - days * 864e5).toISOString();
        const w = `e2e-${id}-${n}`;
        tx.objectStore("workouts").put({ id: w, started_at: at, ended_at: at, notes: null, routine_id: null });
        tx.objectStore("workout_exercises").put({ id: `${w}-e`, workout_id: w, exercise_id: id, position: 0 });
        sets.forEach(([reps, weight, warm], i) =>
          tx.objectStore("sets").put({ id: `${w}-s${i}`, workout_exercise_id: `${w}-e`, set_no: i + 1, reps, weight, is_warmup: !!warm, rir: null, completed_at: at }),
        );
      });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, logs);
}

const RUN = "Running_Treadmill";

/** Logs cardio sessions into IndexedDB: [daysAgo, [duration_sec, distance_km][]]. */
async function seedCardio(page: Page, id: string, sessions: [number, [number, number][]][]) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ({ id, sessions }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
      sessions.forEach(([days, sets], n) => {
        const at = new Date(Date.now() - days * 864e5).toISOString();
        const w = `e2e-${id}-${n}`;
        tx.objectStore("workouts").put({ id: w, started_at: at, ended_at: at, notes: null, routine_id: null });
        tx.objectStore("workout_exercises").put({ id: `${w}-e`, workout_id: w, exercise_id: id, position: 0 });
        sets.forEach(([duration_sec, distance_km], i) =>
          tx.objectStore("sets").put({ id: `${w}-s${i}`, workout_exercise_id: `${w}-e`, set_no: i + 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: at, duration_sec, distance_km }),
        );
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { id, sessions },
  );
}

const LOGS = [
  // Weighted: one session two months ago (outside 1 month, inside 3 months) and one last week.
  { id: BENCH, sessions: [[60, [[10, 50]]], [7, [[8, 65]]]] as [number, [number, number, boolean?][]][] },
  // Bodyweight: no working set has weight; the weighted warm-up does not count.
  { id: PULLUPS, sessions: [[40, [[6, 0], [5, 20, true]]], [3, [[11, 0], [9, 0]]]] as [number, [number, number, boolean?][]][] },
];

/** The value under a Latest / Best / Change label in the sheet. */
const stat = (sheet: Locator, label: string) => sheet.getByText(label, { exact: true }).locator("xpath=following-sibling::p");

async function expectWeightedSheet(page: Page) {
  const sheet = page.locator(".card", { has: page.getByRole("heading", { name: /Bench Press.* — Progress/ }) });
  await expect(sheet.getByRole("heading", { level: 2 })).toBeVisible();
  for (const name of ["Est. Strength", "Weight", "Volume"]) await expect(sheet.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Reps", exact: true })).toHaveCount(0);
  await expect(sheet.getByRole("combobox")).toHaveValue("3m");
  await sheet.getByRole("button", { name: "Weight", exact: true }).click();
  await expect(stat(sheet, "Latest")).toHaveText("65 kg");
  await expect(stat(sheet, "Best")).toHaveText("65 kg");
  await expect(stat(sheet, "Change")).toHaveText("+15 kg");
  // 1 month leaves out the session two months ago.
  await sheet.getByRole("combobox").selectOption("1m");
  await expect(stat(sheet, "Change")).toHaveText("+0 kg");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
}

async function expectBodyweightSheet(page: Page) {
  const sheet = page.locator(".card", { has: page.getByRole("heading", { name: /Pullups — Progress/i }) });
  await expect(sheet.getByText("Most reps in one set")).toBeVisible();
  for (const name of ["Est. Strength", "Weight", "Volume", "Reps"]) await expect(sheet.getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(sheet.getByRole("combobox")).toHaveValue("3m");
  // Reps with no unit.
  await expect(stat(sheet, "Latest")).toHaveText("11");
  await expect(stat(sheet, "Best")).toHaveText("11");
  await expect(stat(sheet, "Change")).toHaveText("+5");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
}

test("View progress on the exercise page opens the progress sheet, weighted and bodyweight", async ({ page }) => {
  await seed(page, LOGS);

  await page.goto(`/exercises/${BENCH}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Heaviest set over time")).toHaveCount(0);
  await page.getByRole("button", { name: "View progress" }).click();
  await expectWeightedSheet(page);
  // Still on the exercise page.
  await expect(page).toHaveURL(new RegExp(`/exercises/${BENCH}`));

  await page.goto(`/exercises/${PULLUPS}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "View progress" }).click();
  await expectBodyweightSheet(page);
});

test("Progress > Exercises opens the same sheet, weighted and bodyweight", async ({ page }) => {
  await seed(page, LOGS);
  await page.goto("/progress?tab=exercises");
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: /Bench Press/ }).click();
  await expectWeightedSheet(page);

  await page.getByRole("button", { name: /Pullups/i }).click();
  await expectBodyweightSheet(page);
});

test("an exercise never logged shows the note and no View progress button", async ({ page }) => {
  await page.goto(`/exercises/${BENCH}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("You haven't logged this exercise yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "View progress" })).toHaveCount(0);
});

test("a cardio exercise charts Distance, Time and Pace", async ({ page }) => {
  // 30 min for 5 km (6:00 /km) three weeks ago, then 29 min for 6 km (4:50 /km) last week.
  await seedCardio(page, RUN, [[21, [[1800, 5]]], [7, [[1740, 6]]]]);
  await page.goto(`/exercises/${RUN}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "View progress" }).click();
  const sheet = page.locator(".card", { has: page.getByRole("heading", { name: /Running.* — Progress/ }) });
  await expect(sheet.getByText("Most reps in one set")).toHaveCount(0);
  for (const name of ["Est. Strength", "Weight", "Volume"]) await expect(sheet.getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(sheet.getByRole("combobox")).toHaveValue("3m");

  // Distance is the default.
  await expect(stat(sheet, "Latest")).toHaveText("6 km");
  await expect(stat(sheet, "Best")).toHaveText("6 km");
  await expect(stat(sheet, "Change")).toHaveText("+1 km");

  await sheet.getByRole("button", { name: "Time", exact: true }).click();
  await expect(stat(sheet, "Latest")).toHaveText("29 min");
  await expect(stat(sheet, "Best")).toHaveText("30 min");
  await expect(stat(sheet, "Change")).toHaveText("-1 min");

  // Pace: lower is better, so Best is the fastest.
  await sheet.getByRole("button", { name: "Pace", exact: true }).click();
  await expect(stat(sheet, "Latest")).toHaveText("4:50 /km");
  await expect(stat(sheet, "Best")).toHaveText("4:50 /km");
  await expect(stat(sheet, "Change")).toHaveText("-1:10 /km");
});
