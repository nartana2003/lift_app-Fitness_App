import { test, expect, type Page } from "@playwright/test";

// Live-workout suggestion (held at the same weight and reps it reads "Repeat last session"): when the lift would go up but its muscle has had a much busier
// week than usual, the weight is held and the reason says so. Without the spike it goes up.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const FLY = "Dumbbell_Flyes";

/** Puts workouts straight into IndexedDB: [exercise, start ISO, number of sets, reps, weight]. */
async function seedHistory(page: Page, spike: boolean) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ([bench, fly, spike]) => {
      const monday = new Date();
      monday.setHours(0, 0, 0, 0);
      monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      const weekAt = (weeksAgo: number, days: number) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7 * weeksAgo + days).toISOString();
      // Four trained weeks of 4 chest sets (last week's is the bench session at the top of its range), then a busy week.
      const logs: [string, string, number, number, number][] = [
        [bench, weekAt(1, 1), 4, 12, 60],
        [fly, weekAt(2, 1), 4, 10, 10],
        [fly, weekAt(3, 1), 4, 10, 10],
        [fly, weekAt(4, 1), 4, 10, 10],
      ];
      if (spike) logs.push([fly, weekAt(0, 0), 8, 10, 10]);
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const tx = db.transaction(["workouts", "workout_exercises", "sets", "active"], "readwrite");
      logs.forEach(([id, at, n, reps, weight], i) => {
        const w = `e2e-load-${i}`;
        tx.objectStore("workouts").put({ id: w, started_at: at, ended_at: at, notes: null, routine_id: null });
        tx.objectStore("workout_exercises").put({ id: `${w}-e`, workout_id: w, exercise_id: id, position: 0 });
        for (let s = 0; s < n; s++)
          tx.objectStore("sets").put({ id: `${w}-s${s}`, workout_exercise_id: `${w}-e`, set_no: s + 1, reps, weight, is_warmup: false, rir: null, completed_at: at });
      });
      tx.objectStore("active").put({
        key: "active",
        id: "w-live",
        started_at: new Date().toISOString(),
        routine_id: null,
        name: null,
        exercises: [{ id: "card-bench", exercise_id: bench, sets: [1, 2, 3, 4].map((n) => ({ id: `set-${n}`, reps: "", weight: "", is_warmup: false, rir: null, done: false })), target_reps: "8-12" }],
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    [BENCH, FLY, spike] as const,
  );
}

test("a busy chest week holds the bench weight and says why", async ({ page }) => {
  await seedHistory(page, true);
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /Expand Barbell Bench Press/ }).click();
  await expect(page.getByText("High chest volume this week. Hold at 60.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Repeat last session: 4.12 @ 60kg/ })).toBeVisible();
});

test("a normal week still raises the bench weight", async ({ page }) => {
  await seedHistory(page, false);
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /Expand Barbell Bench Press/ }).click();
  await expect(page.getByRole("button", { name: /Use suggestion: 4.8 @ 62\.5kg/ })).toBeVisible();
  await expect(page.getByText(/High chest volume/)).toHaveCount(0);
});
