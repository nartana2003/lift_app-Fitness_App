import { test, expect, type Page } from "@playwright/test";

// Catch-up plan limits on the Progress tab's Weekly goals card: a day at the set cap
// (24 sets) takes nothing more, and a muscle's sets avoid the day next to a day that
// trains it. The clock is fixed to Wednesday 14 Oct 2026 (week Mon 12 .. Sun 18) so the
// training days are known. Only Chest is behind (every other target is 0).
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const ROW = "Bent_Over_Barbell_Row";
const SQUAT = "Barbell_Squat";
const WED = "2026-10-14";
const THU = "2026-10-15";
const SAT = "2026-10-17";
const MUSCLES = [
  "Chest", "Back", "Lats", "Traps", "Lower back", "Shoulders", "Biceps", "Triceps", "Forearms",
  "Abs/Core", "Quads", "Hamstrings", "Glutes", "Hips/Adductors/Abductors", "Calves", "Neck",
];

const card = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Weekly goals" }) });

/** Opens the app so the db exists, then seeds goals, a 24-set routine planned today, and the given free days. */
async function seed(page: Page, opts: { sessionsPerWeek: number; freeDays: string[] }) {
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00"));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ({ ids, wed, freeDays, sessionsPerWeek, muscles }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const now = new Date().toISOString();
      const tx = db.transaction(["routines", "routine_exercises", "planned_days", "meta"], "readwrite");
      const targets = Object.fromEntries(muscles.map((m) => [m, m === "Chest" ? 11 : 0]));
      tx.objectStore("meta").put({ key: "goals", value: { sessionsPerWeek, targets } });
      tx.objectStore("routines").put({
        id: "e2e-cap-r",
        name: "E2E Heavy",
        day_label: null,
        source: "manual",
        kind: "routine",
        source_url: null,
        platform: null,
        thumbnail_url: null,
        creator: null,
        notes: null,
        created_at: now,
      });
      ids.forEach((exercise_id, position) =>
        tx.objectStore("routine_exercises").put({ id: `e2e-cap-e${position}`, routine_id: "e2e-cap-r", exercise_id, position, target_sets: 8, target_reps: "8-10" }),
      );
      const day = (date: string, routine_id: string | null) => ({
        id: `e2e-cap-${date}`,
        date,
        routine_id,
        status: "planned",
        workout_id: null,
        skip_reason: null,
        skip_note: null,
        moved_to: null,
        moved_from: null,
        created_at: now,
      });
      tx.objectStore("planned_days").put(day(wed, "e2e-cap-r"));
      for (const d of freeDays) tx.objectStore("planned_days").put(day(d, null));
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { ids: [BENCH, ROW, SQUAT], wed: WED, freeDays: opts.freeDays, sessionsPerWeek: opts.sessionsPerWeek, muscles: MUSCLES },
  );
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
}

const weekday = (page: Page, key: string) => page.evaluate((k) => new Date(k + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" }), key);

test("a 24-set day gets no catch-up and chest skips the day after it", async ({ page }) => {
  await seed(page, { sessionsPerWeek: 3, freeDays: [THU, SAT] });
  const c = card(page);
  const [wed, thu, sat] = [await weekday(page, WED), await weekday(page, THU), await weekday(page, SAT)];

  await expect(c.getByText("3 sets over 1 day", { exact: true })).toBeVisible();
  // The routine's 8 bench sets count toward chest's 11, so 3 are still needed.
  await expect(c.getByLabel("Already planned")).toHaveCount(0);

  const plan = c.getByRole("list", { name: "Catch-up plan" });
  // Wednesday is at the cap, Thursday is the day after Wednesday's chest work, so the sets go to Saturday.
  const satBlock = plan.getByRole("listitem", { name: sat, exact: true });
  // One muted line per exercise: its sets and the muscle they count for.
  await expect(satBlock.getByText("3 sets · Chest", { exact: true })).toBeVisible();
  await expect(plan.getByRole("listitem", { name: wed, exact: true })).toHaveCount(0);
  await expect(plan.getByRole("listitem", { name: thu, exact: true })).toHaveCount(0);
  await expect(c.getByLabel("Could not fit")).toHaveCount(0);

  // Adding it plans a catch-up workout on Saturday and leaves the heavy routine as it was.
  await plan.getByRole("button", { name: "Add to next workout" }).click();
  await expect(satBlock.getByRole("status")).toHaveText(`Planned a catch-up workout on ${sat}.`);
  const sets = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const rows = await new Promise<{ routine_id: string; target_sets: number }[]>((resolve, reject) => {
      const q = db.transaction("routine_exercises").objectStore("routine_exercises").getAll();
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    db.close();
    return rows.filter((r) => r.routine_id === "e2e-cap-r").map((r) => r.target_sets);
  });
  expect(sets).toEqual([8, 8, 8]);
});

test("when the only training day is at the cap, the Catch up section is hidden", async ({ page }) => {
  await seed(page, { sessionsPerWeek: 1, freeDays: [] });
  const c = card(page);

  // Nothing can be placed, so the whole Catch up section is hidden.
  await expect(c.getByRole("heading", { name: "Weekly goals" })).toBeVisible();
  await expect(c.getByRole("heading", { name: "Catch up" })).toHaveCount(0);
  await expect(c.getByRole("list", { name: "Catch-up plan" })).toHaveCount(0);
  await expect(c.getByText("No exercises could be placed this week.")).toHaveCount(0);
  await expect(c.getByLabel("Could not fit")).toHaveCount(0);
  // The chest sets left over show as one quiet line, not a box; tapping it lists them.
  const noRoom = c.getByLabel("No room this week");
  await expect(noRoom).toBeVisible();
  await noRoom.getByRole("button", { name: "No room this week for 1 muscle" }).click();
  await expect(noRoom).toContainText("Chest 3 sets");
});

test("a workout already logged today without a plan keeps today out of the catch-up plan", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00"));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ({ row, muscles }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      // Today 09:00: a Back workout that was never planned. Two sessions a week, so one is left.
      const start = new Date("2026-10-14T09:00:00").toISOString();
      const tx = db.transaction(["meta", "workouts", "workout_exercises", "sets"], "readwrite");
      tx.objectStore("meta").put({ key: "goals", value: { sessionsPerWeek: 2, targets: Object.fromEntries(muscles.map((m) => [m, m === "Chest" ? 11 : 0])) } });
      tx.objectStore("workouts").put({ id: "e2e-cap-w", started_at: start, ended_at: start, notes: null, routine_id: null });
      tx.objectStore("workout_exercises").put({ id: "e2e-cap-we", workout_id: "e2e-cap-w", exercise_id: row, position: 0 });
      for (let i = 0; i < 3; i++)
        tx.objectStore("sets").put({ id: `e2e-cap-s${i}`, workout_exercise_id: "e2e-cap-we", set_no: i + 1, reps: 8, weight: 40, is_warmup: false, rir: null, completed_at: start });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { row: ROW, muscles: MUSCLES },
  );
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const c = card(page);
  const [wed, thu] = [await weekday(page, WED), await weekday(page, THU)];

  await expect(c.getByText(/^\d+ sets? over 1 day$/)).toBeVisible();
  const plan = c.getByRole("list", { name: "Catch-up plan" });
  await expect(plan.getByRole("listitem", { name: thu, exact: true })).toBeVisible();
  await expect(plan.getByRole("listitem", { name: wed, exact: true })).toHaveCount(0);
});
