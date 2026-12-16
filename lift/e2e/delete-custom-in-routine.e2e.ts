import { test, expect, type Page } from "@playwright/test";

// Deleting a custom exercise also takes it out of the routines and the workout in progress,
// so the raw exercise id is never shown in place of a name.
const EXERCISE = "E2E Routine press";

async function seed(page: Page, exerciseId: string) {
  await page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(["routines", "routine_exercises", "active"], "readwrite");
    tx.objectStore("routines").put({ id: "e2e-r", name: "E2E Push", day_label: null, source: "manual", kind: "routine", source_url: null, platform: null, thumbnail_url: null, creator: null, notes: null, created_at: "2026-12-01T00:00:00.000Z" });
    tx.objectStore("routine_exercises").put({ id: "e2e-re", routine_id: "e2e-r", exercise_id: id, position: 0, target_sets: 3, target_reps: "8-12" });
    tx.objectStore("active").put({ key: "active", id: "e2e-w", started_at: new Date().toISOString(), routine_id: "e2e-r", name: "E2E Push", exercises: [{ id: "e2e-ae", exercise_id: id, sets: [] }] });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, exerciseId);
}

test("deleting a custom exercise removes it from the routine and the workout, never showing its id", async ({ page }) => {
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
  await seed(page, id);

  await page.getByRole("button", { name: "Exercise options" }).click();
  await page.getByRole("button", { name: "Delete exercise" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(/\/exercises$/);

  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(id)).toHaveCount(0);
  await expect(page.getByText(EXERCISE)).toHaveCount(0);

  const left = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const n = await new Promise<number>((resolve) => {
      const q = db.transaction("routine_exercises").objectStore("routine_exercises").count();
      q.onsuccess = () => resolve(q.result);
    });
    db.close();
    return n;
  });
  expect(left).toBe(0);
});
