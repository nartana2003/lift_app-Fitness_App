import { test, expect, type Page } from "@playwright/test";

// Stalled lifts on the weekly summary show what the workout's suggestion box shows, and Use keeps
// that suggestion as the start of the lift's next workout: for a lift in a routine (the routine is
// not changed) and for one in no routine. Today is Monday 21 Dec 2026; seven weekly sessions up to
// Saturday 19 Dec miss the bottom of the rep range every time, so the workout drops the weight.
const NOW = new Date("2026-12-21T12:00:00");
const PRESS = "Standing_Military_Press";
const SQUAT = "Barbell_Squat";

async function seed(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ({ press, squat }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const tx = db.transaction(["workouts", "workout_exercises", "sets", "routines", "routine_exercises"], "readwrite");
      for (let i = 0; i < 7; i++) {
        const at = new Date(2026, 10, 7 + 7 * i, 9).toISOString();
        const w = `e2e-use-${i}`;
        tx.objectStore("workouts").put({ id: w, started_at: at, ended_at: new Date(Date.parse(at) + 3600e3).toISOString(), notes: null, routine_id: "e2e-push" });
        ([[press, 3, 7, 40], [squat, 4, 7, 80]] as const).forEach(([exercise_id, sets, reps, weight], j) => {
          tx.objectStore("workout_exercises").put({ id: `${w}-${j}`, workout_id: w, exercise_id, position: j });
          for (let n = 1; n <= sets; n++)
            tx.objectStore("sets").put({ id: `${w}-${j}-${n}`, workout_exercise_id: `${w}-${j}`, set_no: n, reps, weight, is_warmup: false, rir: null, completed_at: at });
        });
      }
      tx.objectStore("routines").put({ id: "e2e-push", name: "Push day", day_label: null, source: "manual", kind: "routine", source_url: null, platform: null, thumbnail_url: null, creator: null, notes: null, created_at: new Date().toISOString() });
      tx.objectStore("routine_exercises").put({ id: "e2e-push-e", routine_id: "e2e-push", exercise_id: press, position: 0, target_sets: 4, target_reps: "8-12" });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { press: PRESS, squat: SQUAT },
  );
}

/** Reads one object store of the app's IndexedDB. */
const read = <T,>(page: Page, store: string) =>
  page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
    });
    const rows = await new Promise<unknown[]>((resolve) => {
      const q = db.transaction(name).objectStore(name).getAll();
      q.onsuccess = () => resolve(q.result);
    });
    db.close();
    return rows;
  }, store) as Promise<T[]>;

test("Use on a stalled lift starts its next workout from the suggestion, in a routine or not", async ({ page }) => {
  await seed(page);
  await page.goto("/progress/summary?view=week&date=2026-12-14");
  await page.waitForLoadState("networkidle");
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Stalled lifts", exact: true }) });
  await expect(card.getByText("40 kg x 7, flat for 4 weeks")).toBeVisible();
  const usePress = card.getByRole("button", { name: "Use for next workout: 3×8 @ 37.5kg" });
  const useSquat = card.getByRole("button", { name: "Use for next workout: 4×8 @ 75kg" });
  await expect(usePress).toBeVisible();
  await expect(useSquat).toBeVisible();

  // Not in a routine: no picker, the target is kept against the lift. It is still there after a reload; Undo drops it.
  await useSquat.click();
  await expect(card.getByText("Your next workout with Barbell Squat starts at 4×8 @ 75kg.")).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(card.getByText("Your next workout with Barbell Squat starts at 4×8 @ 75kg.")).toBeVisible();
  // Kept in the synced next_targets table and queued for upload to the user's other devices.
  type Target = { exercise_id: string; target: { sets: number; reps: number; weight: number } | null };
  expect((await read<Target>(page, "next_targets")).map((r) => `${r.exercise_id} ${r.target?.sets}x${r.target?.reps}@${r.target?.weight}`)).toEqual([`${SQUAT} 4x8@75`]);
  const queued = async () => (await read<{ table: string; row: Target }>(page, "outbox")).filter((o) => o.table === "next_targets").map((o) => (o.row.target ? "set" : "cleared"));
  expect(await queued()).toEqual(["set"]);
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(useSquat).toBeVisible();
  // Undo keeps the row with no target, so the clear syncs too.
  await expect.poll(async () => (await read<Target>(page, "next_targets")).map((r) => r.target)).toEqual([null]);
  expect(await queued()).toEqual(["set", "cleared"]);
  await useSquat.click();
  await expect(card.getByText(/Barbell Squat starts at/)).toBeVisible();

  // In a routine: the same Use, and the routine keeps its sets and reps.
  await usePress.click();
  await expect(card.getByText("Your next workout with Standing Military Press starts at 3×8 @ 37.5kg.")).toBeVisible();
  expect((await read<{ target_sets: number; target_reps: string }>(page, "routine_exercises")).map((e) => `${e.target_sets} x ${e.target_reps}`)).toEqual(["4 x 8-12"]);

  // The routine's workout starts the press from the target, with the routine's 4 sets.
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Start Workout" }).click();
  const list = page.getByRole("group", { name: "Start from" });
  await list.getByRole("combobox").click();
  await page.getByRole("option", { name: /Push day/ }).click();
  await list.getByRole("button", { name: "Start routine" }).click();
  await page.waitForURL("**/workout");
  await page.getByRole("button", { name: /^Expand Standing Military Press/ }).click();
  await expect(page.getByRole("button", { name: "Use suggestion: 4×8 @ 37.5kg" })).toBeVisible();

  // The squat, in no routine, added to the same workout starts from its target too.
  await page.getByRole("button", { name: "+ Add exercise" }).click();
  await page.getByPlaceholder("Search for exercises").fill("Barbell Squat");
  await page.getByText("Barbell Squat", { exact: true }).first().click();
  await page.getByRole("button", { name: "Add 1 exercise" }).click();
  type Active = { exercises: { exercise_id: string; sets: { weight: number; reps: number }[] }[] };
  await expect
    .poll(async () => (await read<Active>(page, "active"))[0]?.exercises.map((e) => `${e.exercise_id} ${e.sets.map((s) => `${s.weight}x${s.reps}`).join(" ")}`))
    .toEqual([`${PRESS} 37.5x8 37.5x8 37.5x8 37.5x8`, `${SQUAT} 75x8 75x8 75x8 75x8`]);
});
