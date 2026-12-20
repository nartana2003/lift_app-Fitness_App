import { test, expect, type Locator, type Page } from "@playwright/test";

// UI-03: weekly goals card on Progress. A fresh profile has no workouts, so every
// muscle is under its default target. Catch up needs something planned or logged this
// week, so the tests plan a gym day today (no routine) first; an empty week only asks
// to plan the week. The plan is fully rule-based: no AI step, nothing to fail offline.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

const card = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Weekly goals" }) });

/** Days in the Catch up plan start closed: taps the header so the exercises show. */
async function openDay(block: Locator) {
  const header = block.locator("button[aria-expanded]");
  await expect(header).toBeVisible();
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
}

async function openDays(plan: Locator) {
  await expect(plan.getByRole("listitem").first()).toBeVisible();
  for (const block of await plan.getByRole("listitem", { name: /^\w{3}$/ }).all()) await openDay(block);
}

async function openDb(page: Page) {
  // A Wednesday at noon: from 20:00 Catch up adds nothing to today, and late in a week few days are left.
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00"));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
}

/** Marks today as a gym day with no routine, as the This Week strip does, so the week is not empty. */
async function seedGymDay(page: Page) {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const tx = db.transaction("planned_days", "readwrite");
    tx.objectStore("planned_days").put({ id: "e2e-ui03-gym", date: today, routine_id: null, status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: d.toISOString() });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

/**
 * Puts a routine with one exercise in the db and plans it for today, the way a sync pull or old data would (no favourites entry).
 * Chest is a focus muscle, so it is among the top muscles Catch up plans for.
 */
async function seedPlannedRoutine(page: Page) {
  await page.evaluate(async (bench) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const tx = db.transaction(["routines", "routine_exercises", "planned_days", "meta"], "readwrite");
    tx.objectStore("meta").put({ key: "goals", value: { focusMuscles: ["Chest"] } });
    tx.objectStore("routines").put({
      id: "e2e-ui03-r",
      name: "E2E Push",
      day_label: null,
      source: "manual",
      kind: "routine",
      source_url: null,
      platform: null,
      thumbnail_url: null,
      creator: null,
      notes: null,
      created_at: new Date().toISOString(),
    });
    tx.objectStore("routine_exercises").put({ id: "e2e-ui03-e0", routine_id: "e2e-ui03-r", exercise_id: bench, position: 0, target_sets: 4, target_reps: "6-8" });
    tx.objectStore("planned_days").put({
      id: "e2e-ui03-day",
      date: today,
      routine_id: "e2e-ui03-r",
      status: "planned",
      workout_id: null,
      skip_reason: null,
      skip_note: null,
      moved_to: null,
      moved_from: null,
      created_at: new Date().toISOString(),
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, BENCH);
}

test("an empty week asks to plan the week first, with no suggestions", async ({ page }) => {
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const c = card(page);
  await expect(c.getByRole("heading", { name: "Catch up" })).toBeVisible();
  const link = c.getByRole("link", { name: "Plan your week first" });
  await expect(link).toBeVisible();
  await expect(c.getByRole("list", { name: "Catch-up plan" })).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Add all to my week" })).toHaveCount(0);
  await link.click();
  await expect(page).toHaveURL(/\/$/);
});

test("weekly goals card shows the rule-based catch-up plan with no AI step", async ({ page }) => {
  await openDb(page);
  await seedGymDay(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle"); // let React hydrate before clicking

  const c = card(page);
  await expect(c.getByRole("heading", { name: "Weekly goals" })).toBeVisible();
  await expect(c.getByRole("heading", { name: "Catch up" })).toBeVisible();

  // The plan is rule-based: exercise links per training day, with a one-tap add.
  const plan = c.getByRole("list", { name: "Catch-up plan" });
  await expect(plan).toBeVisible();
  await openDays(plan);
  await expect(plan.locator('a[href^="/exercises/"]').first()).toBeVisible();
  await expect(plan.getByRole("button", { name: "Add to next workout" })).toBeVisible();
  await expect(c.getByRole("button", { name: "Add all to my week" })).toBeVisible();

  // No AI controls on the card.
  await expect(c.getByRole("button", { name: /AI/ })).toHaveCount(0);
});

test("catch-up adds sets to the planned routine as a copy and does not star exercises", async ({ page }) => {
  await openDb(page);
  await seedPlannedRoutine(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");

  const c = card(page);
  const today = await page.evaluate(() => new Date().toLocaleDateString(undefined, { weekday: "short" }));
  const plan = c.getByRole("list", { name: "Catch-up plan" });
  // Chest work lands on the day whose routine already trains chest, as more sets on that exercise.
  const todayBlock = plan.getByRole("listitem", { name: today, exact: true });
  await openDay(todayBlock);
  await expect(todayBlock.getByText(/^\+\d+ sets? · Chest$/)).toBeVisible();

  // The routine's 4 planned bench sets already count toward chest, so they are not asked for again.
  await expect(c.getByLabel("Already planned")).toHaveCount(0);
  await expect(c.getByText("Your planned routines already cover your remaining sets.")).toHaveCount(0);
  // Chest shows the planned sets as a striped projection on its bar.
  await expect(c.getByLabel(/done, \d+ more projected$/).first()).toBeVisible();
  // Catch-up copies never show up under My routines.
  await page.goto("/exercises?view=routines");
  await expect(page.getByText(/\+ catch up$/)).toHaveCount(0);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");

  await todayBlock.getByRole("button", { name: /Add to/ }).click();
  // Today shows Added while other days are left to add; once everything is added, Catch up hides.
  await expect(todayBlock.getByRole("button", { name: /Add to/ })).toHaveCount(0);

  const result = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const all = <T,>(store: string) =>
      new Promise<T[]>((resolve, reject) => {
        const q = db.transaction(store).objectStore(store).getAll();
        q.onsuccess = () => resolve(q.result as T[]);
        q.onerror = () => reject(q.error);
      });
    const routines = await all<{ id: string; name: string }>("routines");
    const exercises = await all<{ routine_id: string; exercise_id: string; target_sets: number }>("routine_exercises");
    const meta = await all<{ key: string; value: unknown }>("meta");
    db.close();
    const copy = routines.find((r) => r.name === "E2E Push + catch up");
    return {
      names: routines.map((r) => r.name).sort(),
      copy: exercises.filter((e) => e.routine_id === copy?.id).map((e) => ({ id: e.exercise_id, sets: e.target_sets })),
      originalSets: exercises.filter((e) => e.routine_id === "e2e-ui03-r").map((e) => e.target_sets),
      favourites: meta.find((m) => m.key === "favorites")?.value ?? null,
    };
  });
  expect(result.names).toEqual(["E2E Push", "E2E Push + catch up"]);
  expect(result.originalSets).toEqual([4]);
  // The planned exercise gets the extra sets; at most 6 exercises (counting the routine's own) land on one day.
  expect(result.copy.find((e) => e.id === BENCH)!.sets).toBeGreaterThan(4);
  expect(result.copy.length).toBeLessThanOrEqual(6);
  // The plan's own picks are never starred.
  expect(result.favourites === null || (result.favourites as string[]).length === 0).toBe(true);
});

test("Add all to my week plans every training day in one tap", async ({ page }) => {
  await openDb(page);
  await seedGymDay(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");

  const c = card(page);
  const plan = c.getByRole("list", { name: "Catch-up plan" });
  await expect(plan.getByRole("button", { name: /^Add to/ }).first()).toBeVisible();
  await c.getByRole("button", { name: "Add all to my week" }).click();
  // Everything is added, so the Catch up section hides and the bars show the sets as planned.
  await expect(c.getByRole("heading", { name: "Catch up" })).toHaveCount(0);
  await expect(plan).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Add all to my week" })).toHaveCount(0);
  await expect(c.getByLabel(/done, \d+ more projected$/).first()).toBeVisible();
});

test("each exercise in the catch-up plan can be added on its own", async ({ page }) => {
  await openDb(page);
  await seedGymDay(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");

  const c = card(page);
  const plan = c.getByRole("list", { name: "Catch-up plan" });
  await openDays(plan);
  const one = plan.getByRole("button", { name: /^Add .+ to \w{3}$/ }).first();
  const label = (await one.getAttribute("aria-label"))!;
  const name = label.replace(/^Add /, "").replace(/ to \w{3}$/, "");
  await one.click();
  await expect(plan.getByRole("button", { name: `${name} added` })).toBeDisabled();
  await expect(plan.getByRole("status").first()).toBeVisible();
});

/** The workout in progress, as stored: exercise id -> number of sets. */
async function activeSets(page: Page): Promise<Record<string, number> | null> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const w = await new Promise<{ exercises: { exercise_id: string; sets: unknown[] }[] } | undefined>((resolve, reject) => {
      const q = db.transaction("active").objectStore("active").get("active");
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    db.close();
    return w ? Object.fromEntries(w.exercises.map((e) => [e.exercise_id, e.sets.length])) : null;
  });
}

test("with a workout in progress, catch-up adds the planned sets to it once", async ({ page }) => {
  await openDb(page);
  await seedGymDay(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const c = card(page);
  const today = await page.evaluate(() => new Date().toLocaleDateString(undefined, { weekday: "short" }));
  const todayBlock = c.getByRole("list", { name: "Catch-up plan" }).getByRole("listitem", { name: today, exact: true });
  // The first suggestion for today: its exercise and its planned sets.
  await openDay(todayBlock);
  const first = todayBlock.getByRole("button", { name: new RegExp(`^Add .+ to ${today}$`) }).first();
  const name = (await first.getAttribute("aria-label"))!.replace(/^Add /, "").replace(` to ${today}`, "");
  const href = (await todayBlock.getByRole("link", { name, exact: true }).getAttribute("href"))!;
  const id = decodeURIComponent(href.replace("/exercises/", ""));
  const line = (await first.locator("xpath=..").getByText(/^\+?\d+ sets? · /).textContent())!;
  const planned = Number(line.match(/\d+/)![0]);

  // A workout is in progress with that exercise at 2 sets.
  await page.evaluate(async (exerciseId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const set = (n: number) => ({ id: `e2e-ui03-s${n}`, reps: 8, weight: 40, is_warmup: false, rir: null, done: false });
    const tx = db.transaction("active", "readwrite");
    tx.objectStore("active").put({ key: "active", id: "e2e-ui03-w", started_at: new Date().toISOString(), routine_id: null, name: "E2E", exercises: [{ id: "e2e-ui03-x", exercise_id: exerciseId, sets: [set(0), set(1)] }] });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, id);
  await page.reload();
  await page.waitForLoadState("networkidle");

  // Its + puts the planned sets on the exercise already in the workout.
  await todayBlock.getByRole("button", { name: `Add ${name} to ${today}` }).click();
  await expect(todayBlock.getByRole("status")).toHaveText(`Added ${planned} set${planned === 1 ? "" : "s"} to your current workout.`);
  await expect(todayBlock.getByRole("button", { name: `${name} added` })).toBeDisabled();
  await expect.poll(() => activeSets(page).then((s) => s?.[id])).toBe(2 + planned);

  // The day's Add then takes only the rest, and nothing is added twice.
  const before = await activeSets(page);
  const rest = todayBlock.getByRole("button", { name: "Add to next workout" });
  if (await rest.count()) {
    await rest.click();
    await expect(todayBlock.getByText("Added", { exact: true })).toBeVisible();
  }
  const after = await activeSets(page);
  expect(after![id]).toBe(2 + planned);
  expect(Object.keys(after!).length).toBeGreaterThanOrEqual(Object.keys(before!).length);

  // Reopened, today's suggestions show as added and the workout is unchanged.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(todayBlock.getByRole("button", { name: `${name} added` })).toBeDisabled();
  await expect(todayBlock.getByRole("button", { name: "Add to next workout" })).toHaveCount(0);
  expect(await activeSets(page)).toEqual(after);
});

test("from 20:00 catch-up adds nothing to today, unless a workout is in progress", async ({ page }) => {
  await openDb(page);
  await seedGymDay(page);
  await page.clock.setFixedTime(new Date("2026-10-14T20:30:00"));
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const plan = card(page).getByRole("list", { name: "Catch-up plan" });
  const today = await page.evaluate(() => new Date().toLocaleDateString(undefined, { weekday: "short" }));
  await expect(plan.getByRole("button", { name: "Add to next workout" })).toBeVisible();
  await expect(plan.getByRole("listitem", { name: today, exact: true })).toHaveCount(0);

  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction("active", "readwrite");
    tx.objectStore("active").put({ key: "active", id: "e2e-ui03-late", started_at: new Date().toISOString(), routine_id: null, name: "E2E", exercises: [] });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(plan.getByRole("listitem", { name: today, exact: true })).toBeVisible();
});

test("an exercise removed from the workout in progress can be added from catch-up again", async ({ page }) => {
  await openDb(page);
  await seedGymDay(page);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction("active", "readwrite");
    tx.objectStore("active").put({ key: "active", id: "e2e-ui03-w2", started_at: new Date().toISOString(), routine_id: null, name: "E2E", exercises: [] });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const today = await page.evaluate(() => new Date().toLocaleDateString(undefined, { weekday: "short" }));
  const block = card(page).getByRole("list", { name: "Catch-up plan" }).getByRole("listitem", { name: today, exact: true });
  await openDay(block);
  const first = block.getByRole("button", { name: new RegExp(`^Add .+ to ${today}$`) }).first();
  const name = (await first.getAttribute("aria-label"))!.replace(/^Add /, "").replace(` to ${today}`, "");
  await first.click();
  await expect(block.getByRole("button", { name: `${name} added` })).toBeDisabled();

  // Take it out of the workout through the workout screen, then come back.
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Expand / }).click(); // the card starts collapsed
  await page.getByRole("button", { name: "Options" }).first().click();
  await page.getByRole("button", { name: "Remove exercise" }).click();
  await expect.poll(() => activeSets(page)).toEqual({});
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  await block.getByRole("button", { name: `Add ${name} to ${today}` }).click();
  await expect(block.getByRole("button", { name: `${name} added` })).toBeDisabled();
  await expect.poll(async () => Object.keys((await activeSets(page)) ?? {}).length).toBe(1);
});

test("a closed day adds from its header, and stays open through a swap on the Exercises tab", async ({ page }) => {
  await openDb(page);
  await seedGymDay(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const today = await page.evaluate(() => new Date().toLocaleDateString(undefined, { weekday: "short" }));
  const plan = card(page).getByRole("list", { name: "Catch-up plan" });
  const block = plan.getByRole("listitem", { name: today, exact: true });
  const header = block.locator("button[aria-expanded]");
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await expect(block.getByRole("link")).toHaveCount(0);

  await openDay(block);
  await block.getByRole("link", { name: /^Swap / }).first().click();
  await expect(page).toHaveURL(/\/exercises\?.*swap=/);
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/progress$/);
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(block.getByRole("link", { name: /^Swap / }).first()).toBeVisible();

  // Closed again, the header's Add still works.
  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await plan.getByRole("button", { name: "Add to next workout" }).click();
  await expect(block.getByRole("status")).toBeVisible();
  await expect(header).toHaveAttribute("aria-expanded", "false");
});
