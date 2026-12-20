import { test, expect, type Locator, type Page } from "@playwright/test";

// The week's Catch up plan is saved (catch_up_weeks) at the first swap or add, so it
// stays the same after a reload; the old browser-only data moves into it; and once the
// week is over the "+ catch up" copy is removed and the day points back to the user's
// routine. The clock starts on Wednesday 14 Oct 2026 (week Mon 12 .. Sun 18).
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const MON = "2026-10-12";
const WED = "2026-10-14";
const FRI = "2026-10-16";
const MUSCLES = [
  "Chest", "Back", "Lats", "Traps", "Lower back", "Shoulders", "Biceps", "Triceps", "Forearms",
  "Abs/Core", "Quads", "Hamstrings", "Glutes", "Hips/Adductors/Abductors", "Calves", "Neck",
];

const card = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Weekly goals" }) });

async function openDay(block: Locator) {
  const header = block.locator("button[aria-expanded]");
  await expect(header).toBeVisible();
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
}

type Stores = Record<string, Record<string, unknown>[]>;

/** Every row of the given stores. */
const read = (page: Page, stores: string[]) =>
  page.evaluate(async (names) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const out: Record<string, Record<string, unknown>[]> = {};
    for (const n of names) {
      out[n] = await new Promise((resolve, reject) => {
        const q = db.transaction(n).objectStore(n).getAll();
        q.onsuccess = () => resolve(q.result);
        q.onerror = () => reject(q.error);
      });
    }
    db.close();
    return out;
  }, stores) as Promise<Stores>;

/**
 * Chest behind by 11 sets and Back by 6, two sessions a week, today a gym day with no routine
 * and the user's "E2E Push" (4 bench sets) planned on Friday.
 */
async function seed(page: Page, legacy = false) {
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00"));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ({ bench, wed, fri, mon, muscles, legacy }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const now = new Date().toISOString();
      const tx = db.transaction(["routines", "routine_exercises", "planned_days", "meta"], "readwrite");
      const behind: Record<string, number> = { Chest: 11, Back: 6 };
      tx.objectStore("meta").put({ key: "goals", value: { sessionsPerWeek: 2, targets: Object.fromEntries(muscles.map((m) => [m, behind[m] ?? 0])) } });
      tx.objectStore("routines").put({ id: "e2e-saved-r", name: "E2E Push", day_label: null, source: "manual", kind: "routine", source_url: null, platform: null, thumbnail_url: null, creator: null, notes: null, created_at: now });
      tx.objectStore("routine_exercises").put({ id: "e2e-saved-e0", routine_id: "e2e-saved-r", exercise_id: bench, position: 0, target_sets: 4, target_reps: "8-10" });
      tx.objectStore("planned_days").put({ id: "e2e-saved-wed", date: wed, routine_id: null, status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: now });
      tx.objectStore("planned_days").put({ id: "e2e-saved-fri", date: fri, routine_id: "e2e-saved-r", status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: now });
      // As an older version of the app kept it: swaps in localStorage, additions in meta.
      if (legacy) tx.objectStore("meta").put({ key: "catchUpAdded", value: { [fri]: { routine_id: "e2e-old-copy", sets: 2 } } });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      if (legacy) localStorage.setItem("lift.catchUpSwaps", JSON.stringify({ week: mon, swaps: { [`${fri}|${bench}`]: "Dumbbell_Bench_Press" } }));
    },
    { bench: BENCH, wed: WED, fri: FRI, mon: MON, muscles: MUSCLES, legacy },
  );
}

test("a swap and an add are saved with the week, stay after a reload, and the copy is tidied once the week is over", async ({ page }) => {
  await seed(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const fri = await page.evaluate((k) => new Date(k + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" }), FRI);
  const plan = card(page).getByRole("list", { name: "Catch-up plan" });
  const block = plan.getByRole("listitem", { name: fri, exact: true });

  // Swap a suggestion on the Exercises tab: the plan is saved with the pick.
  await openDay(block);
  const swap = block.getByRole("link", { name: /^Swap / }).first();
  const original = (await swap.getAttribute("aria-label"))!.replace(/^Swap /, "");
  await swap.click();
  await expect(page).toHaveURL(/\/exercises\?.*swap=/);
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("Search for exercises").fill("Incline Dumbbell Press");
  const pick = page.getByRole("button", { name: /Incline Dumbbell Press/ }).first();
  await pick.click();
  await expect(page).toHaveURL(/\/progress$/);
  await page.waitForLoadState("networkidle");
  await openDay(block);
  await expect(block.getByRole("link", { name: /Incline Dumbbell Press/ }).first()).toBeVisible();
  await expect.poll(async () => {
    const week = (await read(page, ["catch_up_weeks"])).catch_up_weeks.find((w) => w.week === MON);
    const data = week?.data as { plan: unknown; swaps: Record<string, string> } | undefined;
    return !!data?.plan && Object.keys(data.swaps).length;
  }).toBe(1);

  // Add Friday only: a copy of E2E Push is planned there, recorded with the routine it came from.
  await expect(plan.getByRole("listitem")).not.toHaveCount(0);
  await block.getByRole("button", { name: `Add to ${fri}` }).click();
  await expect(block.getByRole("status")).toHaveText(`Added to E2E Push on ${fri}.`);

  // After a reload the same plan shows: Friday added with the pick still in place, today still to add.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(block.getByText("Added", { exact: true })).toBeVisible();
  await expect(plan.getByRole("button", { name: "Add to next workout" })).toBeVisible();
  await openDay(block);
  await expect(block.getByRole("link", { name: /Incline Dumbbell Press/ }).first()).toBeVisible();
  await expect(block.getByRole("link", { name: original, exact: true })).toHaveCount(0);
  const before = await read(page, ["catch_up_weeks", "planned_days", "routines"]);
  const added = (before.catch_up_weeks[0].data as { added: Record<string, { routine_id: string; base_id: string }> }).added[FRI];
  expect(added.base_id).toBe("e2e-saved-r");
  const copyId = added.routine_id;
  expect(before.planned_days.find((d) => d.date === FRI)!.routine_id).toBe(copyId);
  expect(before.routines.find((r) => r.id === copyId)!.name).toBe("E2E Push + catch up");

  // The next week: at app start Friday points back to E2E Push and the copy is gone.
  await page.clock.setFixedTime(new Date("2026-10-21T12:00:00"));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(async () => {
    const after = await read(page, ["planned_days", "routines"]);
    return [after.planned_days.find((d) => d.date === FRI)?.routine_id, after.routines.map((r) => r.name).sort()];
  }).toEqual(["e2e-saved-r", ["E2E Push"]]);
});

test("a double tap on a day's Add plans one copy with the sets added once", async ({ page }) => {
  await seed(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const fri = await page.evaluate((k) => new Date(k + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" }), FRI);
  const block = card(page).getByRole("list", { name: "Catch-up plan" }).getByRole("listitem", { name: fri, exact: true });

  await block.getByRole("button", { name: `Add to ${fri}` }).dblclick();
  await expect(block.getByRole("status")).toHaveText(`Added to E2E Push on ${fri}.`);
  await expect.poll(async () => (await read(page, ["catch_up_weeks"])).catch_up_weeks[0]?.data).toBeTruthy();
  const after = await read(page, ["catch_up_weeks", "planned_days", "routines", "routine_exercises"]);
  const added = (after.catch_up_weeks[0].data as { added: Record<string, { routine_id: string; sets: number }> }).added[FRI];
  expect(after.routines.map((r) => r.name).sort()).toEqual(["E2E Push", "E2E Push + catch up"]);
  expect(after.planned_days.find((d) => d.date === FRI)!.routine_id).toBe(added.routine_id);
  // The copy holds the routine's 4 bench sets plus what was added, once.
  const total = after.routine_exercises.filter((e) => e.routine_id === added.routine_id).reduce((n, e) => n + (e.target_sets as number), 0);
  expect(total).toBe(4 + added.sets);

  // After a reload the day shows Added and offers no second add.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(block.getByText("Added", { exact: true })).toBeVisible();
  await expect(block.getByRole("button", { name: `Add to ${fri}` })).toHaveCount(0);
});

test("the old browser-only swaps and additions move into the saved week at app start", async ({ page }) => {
  await seed(page, true);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect.poll(async () => (await read(page, ["catch_up_weeks"])).catch_up_weeks.length).toBe(1);
  const { catch_up_weeks, meta } = await read(page, ["catch_up_weeks", "meta"]);
  expect(catch_up_weeks[0]).toMatchObject({
    week: MON,
    data: { plan: null, swaps: { [`${FRI}|${BENCH}`]: "Dumbbell_Bench_Press" }, added: { [FRI]: { routine_id: "e2e-old-copy", sets: 2 } }, done: [] },
    updated_at: "1970-01-01T00:00:00.000Z",
  });
  expect(meta.some((m) => m.key === "catchUpAdded")).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("lift.catchUpSwaps"))).toBeNull();
});

test("a saved plan drops a skipped day and plans its sets again on the days left", async ({ page }) => {
  await seed(page);
  const thu = "2026-10-15";
  const row = "Bent_Over_Barbell_Row";
  // Saved earlier this week: Chest today, Back on Thursday. Thursday is then skipped.
  await page.evaluate(
    async ({ bench, row, mon, wed, thu }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const now = new Date().toISOString();
      const tx = db.transaction(["catch_up_weeks", "planned_days"], "readwrite");
      const add = (exercise_id: string, muscle: string, date: string) => ({ exercise_id, muscle, date, sets: 3, reason: "", in_routine: false, also: [] });
      tx.objectStore("catch_up_weeks").put({
        week: mon,
        data: { plan: { trainingDays: [wed, thu], additions: [add(bench, "Chest", wed), add(row, "Back", thu)], unmet: [] }, swaps: {}, added: {}, done: [] },
        updated_at: now,
      });
      tx.objectStore("planned_days").put({ id: "e2e-saved-thu", date: thu, routine_id: null, status: "skipped", workout_id: null, skip_reason: "busy", skip_note: null, moved_to: null, moved_from: null, created_at: now });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { bench: BENCH, row, mon: MON, wed: WED, thu },
  );
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const short = (k: string) => page.evaluate((key) => new Date(key + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" }), k);
  const plan = card(page).getByRole("list", { name: "Catch-up plan" });
  await expect(plan.getByRole("listitem", { name: await short(WED), exact: true })).toBeVisible();
  await expect(plan.getByRole("listitem", { name: await short(thu), exact: true })).toHaveCount(0);
  const days = plan.getByRole("listitem").filter({ has: page.locator("button[aria-expanded]") });
  for (let i = 0; i < (await days.count()); i++) await openDay(days.nth(i));
  // The saved Chest suggestion stays today; Thursday's Back sets are planned again.
  await expect(plan.getByRole("listitem", { name: await short(WED), exact: true }).getByText(/sets? · Chest/).first()).toBeVisible();
  await expect(plan.getByText(/sets? · Back/).first()).toBeVisible();

  // The next add saves the plan as it is now.
  await plan.getByRole("button", { name: "Add to next workout" }).click();
  await expect.poll(async () => {
    const week = (await read(page, ["catch_up_weeks"])).catch_up_weeks.find((w) => w.week === MON);
    const additions = (week?.data as { plan: { additions: { muscle: string; date: string }[] } }).plan.additions;
    return additions.some((a) => a.muscle === "Back" && a.date !== thu);
  }).toBe(true);
});
