import { test, expect, type Page } from "@playwright/test";

// A lift stalled for 4 weeks and four weeks of food are put in the device database. Low protein
// is then named as a possible reason on Progress, in the summary and in the workout.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const ADVICE = "Try a different rep range, or swap in a close variation for a few weeks.";
const LOW = /^Low protein might be why\. You averaged 70 g a day\./;

async function seed(page: Page, days: number, protein: number) {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/food");
  await page.waitForLoadState("networkidle");
  await page.getByRole("textbox", { name: "Calories a day" }).fill("2000");
  await page.getByRole("textbox", { name: "Protein a day" }).fill("120");
  await page.getByRole("button", { name: "Start logging" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(
    async ({ days, protein, exercise }) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction(["meals", "workouts", "workout_exercises", "sets", "active"], "readwrite");
      for (let i = 1; i <= days; i++) {
        const t = new Date();
        t.setDate(t.getDate() - i);
        const date = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
        const at = `${date}T02:00:00.000Z`;
        tx.objectStore("meals").put({
          id: crypto.randomUUID(), date, eaten_at: at, name: "All food", serves: 1, source: "manual", photo_path: null, updated_at: at, deleted_at: null,
          ingredients: [{ food_id: "own", name: "All food", grams: 100, unit: "g", amount: 100, rough: false, per100: { kcal: 2000, protein } }],
        });
      }
      [45, 38, 31, 24, 17, 10, 3].forEach((back, i) => {
        const at = new Date(Date.now() - back * 864e5).toISOString();
        const w = `e2e-food-${i}`;
        tx.objectStore("workouts").put({ id: w, started_at: at, ended_at: at, notes: null, routine_id: null });
        tx.objectStore("workout_exercises").put({ id: `${w}-e`, workout_id: w, exercise_id: exercise, position: 0 });
        for (const n of [1, 2, 3]) tx.objectStore("sets").put({ id: `${w}-s${n}`, workout_exercise_id: `${w}-e`, set_no: n, reps: 10, weight: 60, is_warmup: false, rir: null, completed_at: at });
      });
      tx.objectStore("active").put({
        key: "active", id: "e2e-food-live", started_at: new Date().toISOString(), routine_id: null, name: null,
        exercises: [{ id: "e2e-food-card", exercise_id: exercise, target_reps: "8-12", sets: ["a", "b", "c"].map((id) => ({ id, reps: "", weight: "", is_warmup: false, rir: null, done: false })) }],
      });
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
    },
    { days, protein, exercise: BENCH },
  );
}

async function openCard(page: Page) {
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  return page.locator("section").filter({ has: page.getByRole("heading", { name: "Stalled lifts" }) });
}

test("low protein is named on Progress, in the summary and in the workout", async ({ page }) => {
  await seed(page, 22, 70);
  const card = await openCard(page);
  await expect(card.getByText("Low protein might be why")).toBeVisible();
  await expect(card.getByText(ADVICE)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await card.getByRole("button", { name: "Show workout changes" }).click();
  await expect(card.getByText(ADVICE)).toBeVisible();

  await page.goto("/progress/summary?view=week");
  await expect(page.getByText(LOW)).toBeVisible();

  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Expand / }).click();
  await expect(page.getByText(LOW)).toBeVisible();
});

test("with enough eaten or too little logged, the workout advice stays", async ({ page }) => {
  await seed(page, 22, 120);
  const card = await openCard(page);
  await expect(card.getByText("You are eating enough, so food is probably not why.")).toBeVisible();
  await expect(card.getByText(ADVICE)).toBeVisible();
});

test("with too few days logged, it asks for more and does not guess", async ({ page }) => {
  await seed(page, 6, 20);
  const card = await openCard(page);
  await expect(card.getByText(/^6 full days of food logged in the last 4 weeks\./)).toBeVisible();
  await expect(card.getByText(ADVICE)).toBeVisible();
  await expect(card.getByText(/might be why/)).toHaveCount(0);
});
