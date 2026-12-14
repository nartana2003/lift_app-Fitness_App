import { test, expect, type Page } from "@playwright/test";

// Exercise renames move from meta into their own synced table (db version 6).
// A device that renamed exercises before this update keeps every name, and
// each one is queued for upload; renames and resets made now are queued too.
// The e2e build runs without Supabase, so the upload itself is covered by the
// unit and integration tests.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const SQUAT = "Barbell_Squat";

/** Create the store as the app left it before this update (version 5) with renames in meta. */
async function seedOldStore(page: Page, renames: Record<string, string>) {
  // Any same-origin page that does not open the app's database.
  await page.goto("/exercises.json");
  await page.evaluate(async (renames) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift", 50);
      r.onupgradeneeded = () => {
        const d = r.result;
        const store = (name: string, keyPath: string, indexes: [string, string | string[], boolean?][] = [], autoIncrement = false) => {
          const s = d.createObjectStore(name, { keyPath, autoIncrement });
          for (const [n, k, unique] of indexes) s.createIndex(n, k, { unique: !!unique });
        };
        store("workouts", "id", [["started_at", "started_at"]]);
        store("workout_exercises", "id", [["workout_id", "workout_id"], ["exercise_id", "exercise_id"]]);
        store("sets", "id", [["workout_exercise_id", "workout_exercise_id"]]);
        store("outbox", "seq", [], true);
        store("active", "key");
        store("meta", "key");
        store("measurements", "id", [["type", "type"], ["date", "date"], ["[type+date]", ["type", "date"]]]);
        store("photos", "id", [["taken_at", "taken_at"]]);
        store("custom_exercises", "id", [["name", "name"]]);
        store("routines", "id", [["created_at", "created_at"]]);
        store("routine_exercises", "id", [["routine_id", "routine_id"]]);
        store("planned_days", "id", [["date", "date", true]]);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(["meta"], "readwrite");
    tx.objectStore("meta").put({ key: "renames", value: renames });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, renames);
}

type Snapshot = { renames: { exercise_id: string; name: string | null }[]; outbox: { table: string; op: string; row: Record<string, unknown> }[]; legacy: unknown };

/** What the app's database holds now (read without Dexie). */
async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const all = <T,>(name: string) =>
      new Promise<T[]>((resolve, reject) => {
        const q = db.transaction([name]).objectStore(name).getAll();
        q.onsuccess = () => resolve(q.result as T[]);
        q.onerror = () => reject(q.error);
      });
    const legacy = await new Promise<unknown>((resolve) => {
      const q = db.transaction(["meta"]).objectStore("meta").get("renames");
      q.onsuccess = () => resolve(q.result);
    });
    const out = {
      renames: (await all<{ exercise_id: string; name: string | null }>("exercise_renames")).map((r) => ({ exercise_id: r.exercise_id, name: r.name })),
      outbox: await all<{ table: string; op: string; row: Record<string, unknown> }>("outbox"),
      legacy,
    };
    db.close();
    return out;
  });
}

test("renames made before the update survive it and are queued for upload", async ({ page }) => {
  await seedOldStore(page, { [BENCH]: "My Bench", [SQUAT]: "My Squat" });

  await page.goto(`/exercises/${BENCH}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { level: 1, name: "My Bench" })).toBeVisible();

  // The list uses the names too.
  await page.goto("/exercises");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("Search for exercises").fill("My Squat");
  await expect(page.getByText("My Squat").first()).toBeVisible();

  const s = await snapshot(page);
  expect(s.renames.sort((a, b) => a.exercise_id.localeCompare(b.exercise_id))).toEqual([
    { exercise_id: BENCH, name: "My Bench" },
    { exercise_id: SQUAT, name: "My Squat" },
  ]);
  expect(s.outbox.map((o) => [o.table, o.op, o.row.exercise_id, o.row.name]).sort()).toEqual(
    [
      ["exercise_renames", "upsert", BENCH, "My Bench"],
      ["exercise_renames", "upsert", SQUAT, "My Squat"],
    ].sort(),
  );
  expect(s.legacy).toBeUndefined();

  // A reload does not copy them twice.
  await page.reload();
  await page.waitForLoadState("networkidle");
  expect((await snapshot(page)).outbox).toHaveLength(2);
});

test("a rename and a reset are kept across a reload and each is queued for upload", async ({ page }) => {
  await page.goto(`/exercises/${BENCH}`);
  await page.waitForLoadState("networkidle");
  const original = await page.getByRole("heading", { level: 1 }).innerText();

  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Exercise name" }).fill("Flat Bench");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Flat Bench" })).toBeVisible();

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { level: 1, name: "Flat Bench" })).toBeVisible();

  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("button", { name: /^Reset to/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: original })).toBeVisible();

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { level: 1, name: original })).toBeVisible();

  const s = await snapshot(page);
  // The reset stays as a row with no name, so it can reach other devices.
  expect(s.renames).toEqual([{ exercise_id: BENCH, name: null }]);
  expect(s.outbox.map((o) => [o.table, o.row.name])).toEqual([
    ["exercise_renames", "Flat Bench"],
    ["exercise_renames", null],
  ]);
});
