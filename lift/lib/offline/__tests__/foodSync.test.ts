import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// The food log and its sync (migration 0013): saving, deleting, later change wins,
// a server without 0013, paged pulls, rejected rows and account switches.
// In-memory fake Supabase only (the real triggers, checks and RLS are covered by
// tests/integration/foodLog.itest.ts).

type Row = Record<string, unknown>;
const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    /** Tables the server does not have (migration not applied). */
    missing: new Set<string>(),
    /** Tables whose uploads are refused for good. */
    refuse: new Set<string>(),
    /** Tables whose uploads fail for now. */
    unwell: new Set<string>(),
    /** A server without meals.ai_guess (migration 0015 not applied). */
    noGuess: false,
    selects: [] as string[],
    /** Runs before each answer, with the select's label. */
    onSelect: undefined as undefined | ((label: string) => unknown),
  };
  const FOOD = ["meals", "foods", "food_settings"];
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const missing = (name: string) => ({ error: { code: "PGRST205", message: `Could not find the table 'public.${name}'` }, status: 404 });
  type Q = { gt?: string; ids?: string[]; limit: number };
  const query = (name: string, columns: string, q: Q): Record<string, unknown> => ({
    eq: () => query(name, columns, q),
    gte: () => query(name, columns, q),
    order: () => query(name, columns, q),
    gt: (_c: string, v: string) => query(name, columns, { ...q, gt: v }),
    in: (_c: string, ids: string[]) => query(name, columns, { ...q, ids }),
    limit: (n: number) => query(name, columns, { ...q, limit: Math.min(n, q.limit) }),
    then: async (ok: (v: unknown) => unknown) => {
      const label = `${name}${q.ids ? ` in ${q.ids.length}` : ""}`;
      state.selects.push(label);
      if ((await state.onSelect?.(label)) === "fail") return ok({ data: null, error: { message: "network" } });
      if (state.missing.has(name)) return ok({ data: null, ...missing(name) });
      if (state.noGuess && name === "meals" && columns.includes("ai_guess")) return ok({ data: null, error: { code: "42703", message: "column meals.ai_guess does not exist" }, status: 400 });
      let rows = [...table(name).values()];
      if (FOOD.includes(name)) {
        rows = rows
          .filter((r) => (!q.gt || (r.id as string) > q.gt) && (!q.ids || q.ids.includes(r.id as string)))
          .sort((a, b) => String(a.id).localeCompare(String(b.id)))
          .slice(0, q.limit)
          .map((r) => Object.fromEntries(columns.split(",").map((c) => [c.trim(), r[c.trim()]])));
      } else if (name === "workouts") rows = rows.map((r) => ({ ...r, workout_exercises: [] }));
      return ok({ data: rows, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      // Supabase returns at most 1000 rows a request, however many there are.
      select: (columns: string) => query(name, columns, { limit: 1000 }),
      upsert: async (row: Record<string, unknown>) => {
        if (state.missing.has(name)) return missing(name);
        if (state.unwell.has(name)) return { error: { code: "57014", message: "timeout" }, status: 503 };
        if (state.noGuess && name === "meals" && "ai_guess" in row) return { error: { code: "PGRST204", message: "Could not find the 'ai_guess' column of 'meals' in the schema cache" }, status: 400 };
        if (state.refuse.has(name)) return { error: { code: "23514", message: "check" }, status: 400 };
        const k = String(name === "food_settings" ? row.user_id : row.id);
        const cur = table(name).get(k);
        // Mirrors the food_log_keep_later trigger.
        if (!FOOD.includes(name) || !cur || Date.parse(row.updated_at as string) > Date.parse(cur.updated_at as string)) table(name).set(k, { ...cur, ...row });
        return { error: null, status: 201 };
      },
      delete: () => ({ eq: async () => ({ error: null, status: 204 }) }),
    }),
  };
  return { state, table, client };
});

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => server.client }));

const net = { onLine: true };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../db");
const { deadLetters, dismissDeadLetters, dismissedCount, enqueue, FOOD_BATCH, FOOD_PAGE, FOOD_SETTINGS_LOADED_KEY, flush, pendingCount, pull, pullFood } = await import("../sync");
const owner = await import("../owner");
const { DEFAULT_FOOD_SETTINGS, deleteMeal, deleteUserFood, foodSettings, foodSettingsLoaded, mealsOn, saveFoodSettings, saveMeal, saveUserFood, supplementsOn, userFoods } = await import("../../food/log");

afterAll(() => vi.unstubAllGlobals());

const UID = server.state.uid;
const OTHER = "22222222-2222-4222-8222-222222222222";
const DAY = "2026-12-24";
const NOW = new Date("2026-12-24T02:00:00.000Z");
const LATER = new Date("2026-12-24T03:00:00.000Z");
const tofu = { food_id: "afcd:F1", name: "Tofu", grams: 200, unit: "g", amount: 200, rough: false, per100: { kcal: 120, iron: 2.66 } };
const lunch = { date: DAY, eaten_at: NOW.toISOString(), name: "Lunch", serves: 1, source: "search" as const, ingredients: [tofu] };
const dal = { kind: "dish" as const, name: "Dal", serves: 4, ingredients: [tofu], per100: null, units: null };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const serverMeal = (n: number, o: Row = {}): Row => ({ ...lunch, id: id(n), user_id: UID, photo_path: null, updated_at: "2026-12-24T02:00:00+00:00", deleted_at: null, ...o });
const putServer = (table: string, row: Row) => server.table(table).set(String(table === "food_settings" ? UID : row.id), row);
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await flush();
    await idle();
  }
};
/** A second device of the same account: an empty store. */
const freshDevice = async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: owner.OWNER_KEY, value: UID });
};

beforeEach(async () => {
  await settle();
  server.state.tables.clear();
  server.state.missing.clear();
  server.state.refuse.clear();
  server.state.unwell.clear();
  server.state.noGuess = false;
  server.state.selects = [];
  server.state.onSelect = undefined;
  net.onLine = true;
  await freshDevice();
});

describe("the food log on this device", () => {
  it("lists a day's meals in the order they were eaten, without deleted ones", async () => {
    net.onLine = false;
    const late = await saveMeal({ ...lunch, name: "Dinner", eaten_at: "2026-12-24T09:00:00.000Z" }, NOW);
    const early = await saveMeal(lunch, NOW);
    await saveMeal({ ...lunch, date: "2026-12-23" }, NOW);
    const gone = await saveMeal(lunch, NOW);
    await deleteMeal(gone.id, LATER);
    expect((await mealsOn(DAY)).map((m) => m.id)).toEqual([early.id, late.id]);
  });

  it("an edit keeps the photo unless it is set or removed, and is always later than the change before it", async () => {
    const m = await saveMeal({ ...lunch, photo_path: `${UID}/a.jpg` }, LATER);
    const edited = await saveMeal({ ...lunch, id: m.id, serves: 2 }, NOW);
    expect(edited).toMatchObject({ id: m.id, serves: 2, photo_path: `${UID}/a.jpg` });
    expect(Date.parse(edited.updated_at)).toBe(LATER.getTime() + 1);
    expect((await saveMeal({ ...lunch, id: m.id, photo_path: null })).photo_path).toBeNull();
    expect(await db.meals.count()).toBe(1);
  });

  it("a row that is not usable throws, storing and queueing nothing", async () => {
    await expect(saveMeal({ ...lunch, serves: 0 })).rejects.toThrow("Not a usable meal");
    await expect(saveUserFood({ ...dal, serves: null })).rejects.toThrow("Not a usable food");
    await expect(saveFoodSettings({ kcal_goal: -5 })).rejects.toThrow("Not usable food settings");
    expect([await db.meals.count(), await db.foods.count(), await db.food_settings.count(), await pendingCount()]).toEqual([0, 0, 0, 0]);
  });

  it("changing a saved food never changes a meal logged with it", async () => {
    const food = await saveUserFood({ kind: "manual", name: "Bar", serves: null, ingredients: null, per100: { kcal: 400 }, units: { piece: 40 } });
    await saveMeal({ ...lunch, ingredients: [{ ...tofu, food_id: food.id, per100: food.per100! }] });
    await saveUserFood({ ...food, per100: { kcal: 100 } });
    await deleteUserFood(food.id);
    expect((await mealsOn(DAY))[0].ingredients[0].per100).toEqual({ kcal: 400 });
    expect(await userFoods()).toEqual([]);
  });

  it("lists the user's foods by name", async () => {
    await saveUserFood(dal);
    await saveUserFood({ ...dal, name: "Chana" });
    expect((await userFoods()).map((f) => f.name)).toEqual(["Chana", "Dal"]);
  });

  it("settings start at the defaults and change one at a time", async () => {
    expect(await foodSettings()).toEqual(DEFAULT_FOOD_SETTINGS);
    expect(DEFAULT_FOOD_SETTINGS.tracked).toHaveLength(13);
    await saveFoodSettings({ diet: "vegan" });
    expect(await saveFoodSettings({ activity: "light" })).toEqual({ ...DEFAULT_FOOD_SETTINGS, diet: "vegan", activity: "light" });
    expect(await foodSettings()).toMatchObject({ diet: "vegan", activity: "light" });
  });

  it("an undefined setting keeps its value and null clears it", async () => {
    await saveFoodSettings({ kcal_goal: 2300, diet: "vegan" });
    await saveFoodSettings({ kcal_goal: undefined, diet: undefined, activity: "light" });
    expect(await foodSettings()).toMatchObject({ kcal_goal: 2300, diet: "vegan", activity: "light" });
    await saveFoodSettings({ kcal_goal: null });
    expect((await foodSettings()).kcal_goal).toBeNull();
  });
});

describe("two devices", () => {
  it("a meal, a food and the settings reach a second device exactly", async () => {
    const m = await saveMeal(lunch, NOW);
    const f = await saveUserFood(dal, NOW);
    const s = await saveFoodSettings({ diet: "vegetarian", kcal_goal: 2300 }, NOW);
    await settle();
    expect(await pendingCount()).toBe(0);
    await freshDevice();
    await pull();
    expect(await mealsOn(DAY)).toEqual([m]);
    expect(await userFoods()).toEqual([f]);
    expect(await foodSettings()).toEqual(s);
  });

  it("a delete reaches the other device, and its older copy cannot come back", async () => {
    const m = await saveMeal(lunch, NOW);
    const f = await saveUserFood(dal, NOW);
    await deleteMeal(m.id, LATER);
    await deleteMeal(m.id, LATER);
    await deleteUserFood(f.id, LATER);
    await settle();
    // The other device still has both, and one unsent older edit of the meal.
    await freshDevice();
    await db.meals.put(m);
    await db.foods.put(f);
    await enqueue([{ table: "meals", op: "upsert", row: { ...m, name: "Old edit" } }]);
    await settle();
    await pullFood();
    expect(server.table("meals").get(m.id)?.deleted_at).toBe(LATER.toISOString());
    expect(await mealsOn(DAY)).toEqual([]);
    expect(await userFoods()).toEqual([]);
  });

  it("saving a deleted meal again (undo) brings it back everywhere", async () => {
    const m = await saveMeal(lunch, NOW);
    await deleteMeal(m.id, NOW);
    await saveMeal(m, NOW);
    await settle();
    await freshDevice();
    await pullFood();
    expect((await mealsOn(DAY)).map((x) => x.id)).toEqual([m.id]);
  });

  it("an older server row never replaces a newer one here", async () => {
    net.onLine = false;
    const m = await saveMeal({ ...lunch, id: id(1), name: "Mine" }, LATER);
    const f = await saveUserFood({ ...dal, id: id(2) }, LATER);
    await db.meta.put({ key: FOOD_SETTINGS_LOADED_KEY, value: true });
    await saveFoodSettings({ diet: "vegan" }, LATER);
    putServer("meals", serverMeal(1));
    putServer("foods", { ...dal, id: f.id, name: "Old", updated_at: NOW.toISOString(), deleted_at: null });
    putServer("food_settings", { ...DEFAULT_FOOD_SETTINGS, updated_at: NOW.toISOString() });
    net.onLine = true;
    await pullFood();
    expect(await db.meals.get(m.id)).toEqual(m);
    expect((await db.foods.get(f.id))?.name).toBe("Dal");
    expect((await foodSettings()).diet).toBe("vegan");
  });

  it("an edit made while the pull is downloading is kept", async () => {
    putServer("meals", serverMeal(1));
    server.state.onSelect = async (label) => {
      if (label === "meals in 1") await saveMeal({ ...lunch, id: id(1), name: "Edited" }, LATER);
    };
    await pullFood();
    expect((await db.meals.get(id(1)))?.name).toBe("Edited");
  });
});

describe("pull", () => {
  it("gets a log longer than one request returns, then only what changed", async () => {
    const n = FOOD_PAGE * 2 + 50;
    for (let i = 0; i < n; i++) putServer("meals", serverMeal(i));
    await pullFood();
    expect(await db.meals.count()).toBe(n);
    server.state.selects = [];
    putServer("meals", serverMeal(3, { name: "Changed", updated_at: LATER.toISOString() }));
    await pullFood();
    expect(server.state.selects.filter((s) => s.startsWith("meals"))).toEqual(["meals", "meals", "meals", "meals in 1"]);
    expect((await db.meals.get(id(3)))?.name).toBe("Changed");
  });

  it("keeps what arrived when a request fails, and the next pull gets the rest", async () => {
    for (let i = 0; i < FOOD_BATCH + 5; i++) putServer("meals", serverMeal(i));
    server.state.onSelect = (label) => (label === "meals in 5" ? "fail" : undefined);
    await pullFood();
    expect(await db.meals.count()).toBe(FOOD_BATCH);
    server.state.onSelect = undefined;
    await pullFood();
    expect(await db.meals.count()).toBe(FOOD_BATCH + 5);
  });

  it("keeps the pages it listed when a later page fails", async () => {
    for (let i = 0; i < FOOD_PAGE + 5; i++) putServer("meals", serverMeal(i));
    let pages = 0;
    server.state.onSelect = (label) => (label === "meals" && ++pages === 2 ? "fail" : undefined);
    await pullFood();
    expect(await db.meals.count()).toBe(FOOD_PAGE);
    server.state.onSelect = undefined;
    await pullFood();
    expect(await db.meals.count()).toBe(FOOD_PAGE + 5);
  });

  it("skips an unusable server row and keeps the others", async () => {
    putServer("meals", serverMeal(1, { ingredients: "x" }));
    putServer("meals", serverMeal(2));
    await pullFood();
    expect((await db.meals.toArray()).map((m) => m.id)).toEqual([id(2)]);
  });

  it("does nothing offline", async () => {
    net.onLine = false;
    await pullFood();
    expect(server.state.selects).toEqual([]);
  });
});

describe("food settings on a new device", () => {
  const real = { ...DEFAULT_FOOD_SETTINGS, diet: "vegan", kcal_goal: 2300, updated_at: NOW.toISOString() };

  it("are not loaded until the server has answered, also when it has none", async () => {
    expect(await foodSettingsLoaded()).toBe(false);
    net.onLine = false;
    await pullFood();
    net.onLine = true;
    server.state.onSelect = (label) => (label === "food_settings" ? "fail" : undefined);
    await pullFood();
    server.state.missing.add("food_settings");
    server.state.onSelect = undefined;
    await pullFood();
    expect(await foodSettingsLoaded()).toBe(false);
    server.state.missing.clear();
    await pullFood();
    expect(await foodSettingsLoaded()).toBe(true);
    expect(await db.food_settings.count()).toBe(0);
  });

  it("load before the meals, and a failed meal download does not hold them back", async () => {
    putServer("food_settings", real);
    server.state.onSelect = async (label) => {
      if (label !== "meals") return;
      expect(await foodSettingsLoaded()).toBe(true);
      expect((await foodSettings()).kcal_goal).toBe(2300);
      return "fail";
    };
    await pullFood();
    expect(server.state.selects[0]).toBe("food_settings");
  });

  it("a row this version cannot read does not count as loaded", async () => {
    putServer("food_settings", { ...real, diet: "keto" });
    await pullFood();
    expect(await foodSettingsLoaded()).toBe(false);
  });

  it("a save made before the first pull never replaces the account's settings", async () => {
    putServer("food_settings", real);
    await saveFoodSettings({ activity: "light" }, LATER);
    await settle();
    expect(server.table("food_settings").get(UID)).toMatchObject({ diet: "vegan", kcal_goal: 2300 });
    await pullFood();
    expect(await foodSettings()).toMatchObject({ diet: "vegan", kcal_goal: 2300, activity: null });
    await saveFoodSettings({ activity: "light" }, LATER);
    await settle();
    expect(server.table("food_settings").get(UID)).toMatchObject({ diet: "vegan", kcal_goal: 2300, activity: "light" });
  });

  it("a save made before the first pull is kept and sent when the account has none", async () => {
    net.onLine = false;
    await saveFoodSettings({ diet: "vegan" }, NOW);
    await saveFoodSettings({ activity: "light" }, NOW);
    net.onLine = true;
    await settle();
    await pullFood();
    expect(await foodSettings()).toMatchObject({ diet: "vegan", activity: "light" });
    expect(server.table("food_settings").get(UID)).toMatchObject({ diet: "vegan", activity: "light" });
  });
});

describe("supplements by day", () => {
  const at = (day: number) => new Date(2026, 11, day, 12);
  const iron = { id: id(7), name: "Iron", on: true, nutrients: { iron: 24 } };
  const doses = async (day: number) => supplementsOn(await foodSettings(), `2026-12-${day}`).map((s) => s.nutrients);
  beforeEach(async () => {
    await db.meta.put({ key: FOOD_SETTINGS_LOADED_KEY, value: true });
  });

  it("adding, changing, switching off and removing one count from that day only", async () => {
    await saveFoodSettings({ supplements: [iron] }, at(10));
    await saveFoodSettings({ supplements: [{ ...iron, nutrients: { iron: 48 } }] }, at(12));
    await saveFoodSettings({ supplements: [{ ...iron, on: false }] }, at(14));
    await saveFoodSettings({ supplements: [iron] }, at(16));
    await saveFoodSettings({ supplements: [] }, at(18));
    expect(await Promise.all([9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(doses))).toEqual([
      [], [{ iron: 24 }], [{ iron: 24 }], [{ iron: 48 }], [{ iron: 48 }], [], [], [{ iron: 24 }], [{ iron: 24 }], [],
    ]);
  });

  it("a change taken back the same day leaves one dose on that day", async () => {
    await saveFoodSettings({ supplements: [iron] }, at(10));
    await saveFoodSettings({ supplements: [{ ...iron, on: false }] }, at(12));
    expect((await foodSettings()).supplements).toEqual([{ ...iron, on: false }]);
    await saveFoodSettings({ supplements: [iron] }, at(12));
    expect([await doses(11), await doses(12)]).toEqual([[{ iron: 24 }], [{ iron: 24 }]]);
  });

  it("other changes leave the log alone, and it reaches a second device", async () => {
    await saveFoodSettings({ supplements: [iron] }, at(10));
    const { supplement_log } = await saveFoodSettings({ diet: "vegan" }, at(12));
    expect(supplement_log).toEqual([{ id: iron.id, name: "Iron", nutrients: { iron: 24 }, from: "2026-12-10", until: null }]);
    await settle();
    await freshDevice();
    await pullFood();
    expect((await foodSettings()).supplement_log).toEqual(supplement_log);
  });

  it("past the cap the oldest ended days go, never one still counting", async () => {
    const zinc = { ...iron, id: id(8), name: "Zinc" };
    await saveFoodSettings({ supplements: [zinc] }, at(1));
    const row = (await db.food_settings.toArray())[0];
    const ended = Array.from({ length: 499 }, (_, i) => ({ id: id(7), name: `old ${i}`, nutrients: {}, from: "2025-01-01", until: "2025-01-02" }));
    await db.food_settings.put({ ...row, supplement_log: [...row.supplement_log, ...ended] });
    const { supplement_log: log } = await saveFoodSettings({ supplements: [zinc, iron] }, at(2));
    expect([log.length, log[0].name, log[1].name, log[499].name]).toEqual([500, "Zinc", "old 1", "Iron"]);
  });
});

describe("a server that is briefly unwell", () => {
  it("keeps a meal queued, sends the rest and sends the meal later", async () => {
    server.state.unwell.add("meals");
    await saveMeal(lunch, NOW);
    await saveUserFood(dal, NOW);
    await settle();
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["meals"]);
    expect(server.table("foods").size).toBe(1);
    expect(await deadLetters()).toEqual([]);
    server.state.unwell.clear();
    await settle();
    expect([server.table("meals").size, await pendingCount()]).toEqual([1, 0]);
  });
});

describe("a server without migration 0013", () => {
  const w = (wid: string) => ({ id: wid, started_at: new Date(Date.now() - 864e5).toISOString(), ended_at: null, notes: null, routine_id: null });

  it("keeps the food log queued, syncs everything else both ways, and sends it once applied", async () => {
    for (const t of ["meals", "foods", "food_settings"]) server.state.missing.add(t);
    const m = await saveMeal(lunch, NOW);
    await saveUserFood(dal, NOW);
    await saveFoodSettings({ diet: "vegan" }, NOW);
    await enqueue([{ table: "workouts", op: "upsert", row: w("w1") }]);
    server.table("workouts").set("w2", w("w2"));
    await settle();
    await pull();
    expect(server.table("workouts").has("w1")).toBe(true);
    expect(await db.workouts.get("w2")).toBeTruthy();
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["meals", "foods", "food_settings"]);
    expect(await deadLetters()).toEqual([]);
    expect(await mealsOn(DAY)).toEqual([m]);

    server.state.missing.clear();
    await settle();
    expect(await pendingCount()).toBe(0);
    expect(server.table("meals").size + server.table("foods").size + server.table("food_settings").size).toBe(3);
  });
});

describe("the AI's first guess", () => {
  const ai_guess = { ingredients: [{ ...tofu, grams: 150, amount: 150, rough: true }], missing: [{ name: "Poi", grams: 80 }] };
  const photoMeal = { ...lunch, source: "photo" as const };

  it("stays as it was through later edits, and reaches a second device", async () => {
    const m = await saveMeal({ ...photoMeal, ai_guess }, NOW);
    const edited = await saveMeal({ ...photoMeal, id: m.id, name: "Mine" }, LATER);
    expect(edited).toMatchObject({ name: "Mine", ingredients: [{ grams: 200 }], ai_guess });
    await settle();
    await freshDevice();
    await pullFood();
    expect(await mealsOn(DAY)).toEqual([edited]);
  });

  it("is not lost when a device that does not have it edits the meal", async () => {
    const m = await saveMeal({ ...photoMeal, ai_guess }, NOW);
    await settle();
    await freshDevice();
    const { ai_guess: _none, ...older } = m;
    await db.meals.put(older);
    await saveMeal({ ...photoMeal, id: m.id, name: "Edited there" }, LATER);
    await settle();
    expect(server.table("meals").get(m.id)).toMatchObject({ name: "Edited there", ai_guess });
  });

  it("a server without the column keeps such meals queued, sends the rest, and gets them once migration 0015 is applied", async () => {
    server.state.noGuess = true;
    const first = await saveMeal(lunch, NOW);
    const m = await saveMeal({ ...photoMeal, ai_guess }, NOW);
    await saveUserFood(dal, NOW);
    await settle();
    expect(server.table("meals").has(first.id)).toBe(true);
    expect(server.table("foods").size).toBe(1);
    expect((await db.outbox.toArray()).map((o) => o.row.id)).toEqual([m.id]);
    // Far past the retry caps it is still queued, never given up on.
    for (let i = 0; i < 25; i++) await flush();
    expect(await deadLetters()).toEqual([]);

    server.state.noGuess = false;
    await settle();
    expect(await pendingCount()).toBe(0);
    expect(server.table("meals").get(m.id)?.ai_guess).toEqual(ai_guess);
  });

  it("a server without the column is still pulled from, keeping a guess that is only here", async () => {
    server.state.noGuess = true;
    await db.meals.put({ ...photoMeal, id: id(1), photo_path: null, updated_at: NOW.toISOString(), deleted_at: null, ai_guess });
    putServer("meals", serverMeal(1, { name: "Changed", updated_at: LATER.toISOString() }));
    putServer("meals", serverMeal(2));
    await pullFood();
    expect(await db.meals.get(id(1))).toMatchObject({ name: "Changed", ai_guess });
    expect(await db.meals.get(id(2))).toBeTruthy();
  });

  it("another failure while downloading does not fall back to a pull without it", async () => {
    putServer("meals", serverMeal(1, { ai_guess }));
    let asked = 0;
    server.state.onSelect = (label) => (label === "meals in 1" && ++asked ? "fail" : undefined);
    await pullFood();
    expect([asked, await db.meals.count()]).toEqual([1, 0]);
  });
});

describe("a meal the server refuses", () => {
  it("is listed, and once dismissed still keeps the device with its account until it is saved again", async () => {
    server.state.refuse.add("meals");
    server.state.refuse.add("food_settings");
    const m = await saveMeal(lunch, NOW);
    await saveFoodSettings({ diet: "vegan" }, NOW);
    await settle();
    expect((await deadLetters()).map((d) => d.table)).toEqual(["meals", "food_settings"]);
    await dismissDeadLetters();
    expect(await dismissedCount()).toBe(1);
    expect(await owner.nothingUnsent()).toBe(false);
    server.state.refuse.clear();
    await saveMeal(m, LATER);
    await settle();
    expect(await owner.nothingUnsent()).toBe(true);
  });
});

describe("account switch", () => {
  it("another account taking the device over clears the food log and the loaded mark", async () => {
    await pullFood();
    await saveMeal(lunch, NOW);
    await saveUserFood(dal, NOW);
    await saveFoodSettings({ diet: "vegan" }, NOW);
    await settle();
    expect(await owner.claimOwner(OTHER)).toBe(true);
    expect([await db.meals.count(), await db.foods.count(), await db.food_settings.count()]).toEqual([0, 0, 0]);
    expect(await foodSettingsLoaded()).toBe(false);
  });

  it("a meal not yet uploaded keeps the device with its account", async () => {
    net.onLine = false;
    await saveMeal(lunch, NOW);
    expect(await owner.claimOwner(OTHER)).toBe(false);
    expect(await db.meals.count()).toBe(1);
  });

  it("a pull still in flight when the account changes writes nothing", async () => {
    putServer("meals", serverMeal(1));
    server.state.onSelect = async (label) => {
      if (label === "meals in 1") await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    };
    await pullFood();
    expect(await db.meals.count()).toBe(0);
  });
});
