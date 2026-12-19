import { test, expect, type Page } from "@playwright/test";

// Deleting a custom exercise that a finished workout used: the exercise goes,
// the workout keeps its logged sets, and one delete is queued for sync (sent
// as a soft delete, migration 0010, so the server never refuses it). The e2e
// build has no Supabase, so the upload itself is covered by unit and
// integration tests (exerciseSoftDelete.test.ts / .itest.ts).
const EXERCISE = "E2E Used press";

async function seedWorkout(page: Page, exerciseId: string) {
  await page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    const at = new Date(Date.now() - 2 * 3600_000).toISOString();
    tx.objectStore("workouts").put({ id: "e2e-w-used", started_at: at, ended_at: new Date(Date.now() - 3600_000).toISOString(), notes: null, routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-we-used", workout_id: "e2e-w-used", exercise_id: id, position: 0 });
    tx.objectStore("sets").put({ id: "e2e-s-used", workout_exercise_id: "e2e-we-used", set_no: 1, reps: 8, weight: 40, is_warmup: false, rir: null, completed_at: at });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, exerciseId);
}

async function stored(page: Page, exerciseId: string) {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const all = <T,>(name: string) =>
      new Promise<T[]>((resolve) => {
        const q = db.transaction(name).objectStore(name).getAll();
        q.onsuccess = () => resolve(q.result as T[]);
      });
    const custom = (await all<{ id: string }>("custom_exercises")).filter((c) => c.id === id).length;
    const sets = (await all<{ id: string }>("sets")).filter((s) => s.id === "e2e-s-used").length;
    const wes = (await all<{ id: string; exercise_id: string }>("workout_exercises")).filter((w) => w.id === "e2e-we-used" && w.exercise_id === id).length;
    const queued = (await all<{ table: string; op: string; row: { id: string } }>("outbox")).filter((o) => o.table === "exercises" && o.row.id === id).map((o) => o.op);
    db.close();
    return { custom, sets, wes, queued };
  }, exerciseId);
}

test("deleting a custom exercise used by a finished workout keeps the workout's sets and queues one delete", async ({ page }) => {
  await page.goto("/exercises/new");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("e.g. Lever Hip Abduction").fill(EXERCISE);
  await page.getByPlaceholder("e.g. Lever Hip Abduction").press("Enter");
  await expect(page.getByText(/^(Filled in from the name|Could not tell from the name)/)).toBeVisible();
  await page.getByRole("button", { name: /^Primary muscles/ }).click();
  await page.getByRole("button", { name: "Chest", exact: true }).click();
  await page.getByRole("button", { name: "Create exercise" }).click();
  await expect(page).toHaveURL(/\/exercises\/custom-/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await seedWorkout(page, id);

  await page.getByRole("button", { name: "Exercise options" }).click();
  await page.getByRole("button", { name: "Delete exercise" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(/\/exercises$/);
  await expect(page.getByText(EXERCISE)).toHaveCount(0);

  const after = await stored(page, id);
  expect(after.custom).toBe(0);
  expect(after.wes).toBe(1);
  expect(after.sets).toBe(1);
  // The create upload, then one delete (flush sends it as a soft delete).
  expect(after.queued).toEqual(["upsert", "delete"]);

  // A reload changes nothing: the delete is still queued once and the sets stay.
  await page.reload();
  await page.waitForLoadState("networkidle");
  expect(await stored(page, id)).toEqual(after);
});
