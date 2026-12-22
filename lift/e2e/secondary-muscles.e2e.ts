import { test, expect } from "@playwright/test";

// Secondary muscles: shown on the exercise detail page, and credited at half a set on Progress.
// Barbell bench press: Chest primary, Shoulders and Triceps secondary.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const SITUP = "3_4_Sit-Up"; // Abs/Core, no secondary muscles

test("detail page lists secondary muscles and Progress credits them half a set", async ({ page }) => {
  await page.goto(`/exercises/${BENCH}`);
  await page.waitForLoadState("networkidle");
  const group = page.getByRole("group", { name: "Secondary muscles" });
  await expect(group).toBeVisible();
  await expect(group.getByText("Triceps", { exact: true })).toBeVisible();
  await expect(group.getByText("Shoulders", { exact: true })).toBeVisible();

  // No empty label for an exercise without secondary muscles.
  await page.goto(`/exercises/${SITUP}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("group", { name: "Secondary muscles" })).toHaveCount(0);

  // Log 3 bench sets and 3 sit-up sets today.
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ([bench, situp]) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      // An hour ago, but never before midnight: in the first hour of a Monday an hour ago is last week.
      const now = Date.now();
      const midnight = new Date(now).setHours(0, 0, 0, 0);
      const start = new Date(Math.max(now - 3600e3, midnight));
      const end = new Date(Math.min(start.getTime() + 2400e3, now));
      const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
      tx.objectStore("workouts").put({ id: "e2e-sec-w", started_at: start.toISOString(), ended_at: end.toISOString(), notes: null, routine_id: null });
      [bench, situp].forEach((ex, p) => {
        tx.objectStore("workout_exercises").put({ id: `e2e-sec-we${p}`, workout_id: "e2e-sec-w", exercise_id: ex, position: p });
        for (let i = 0; i < 3; i++)
          tx.objectStore("sets").put({ id: `e2e-sec-s${p}${i}`, workout_exercise_id: `e2e-sec-we${p}`, set_no: i + 1, reps: 8, weight: 20, is_warmup: false, rir: null, completed_at: start.toISOString() });
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    [BENCH, SITUP],
  );

  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  // The Weekly goals rows show done/target, e.g. "3/11".
  const row = (muscle: string) =>
    page.getByRole("listitem").filter({ has: page.getByText(muscle, { exact: true }) }).filter({ hasText: /\d\/\d/ });
  // Week or month view, this workout is in both. Chest 3, Triceps and Shoulders 1.5, Abs/Core 3 (no secondary, unchanged).
  await expect(row("Chest")).toContainText(/(?<![\d.])3\/\d/);
  await expect(row("Triceps")).toContainText(/(?<![\d.])1\.5\/\d/);
  await expect(row("Shoulders")).toContainText(/(?<![\d.])1\.5\/\d/);
  await expect(row("Abs/Core")).toContainText(/(?<![\d.])3\/\d/);
});
