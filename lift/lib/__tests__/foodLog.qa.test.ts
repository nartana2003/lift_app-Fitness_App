import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// QA for the food log (migration 0013): retries, offline, clock skew, a second
// account, backup and restore, hostile text, paging and client/database parity.

type Row = Record<string, unknown>;
const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    /** `${user}/${table}` -> key -> row, so one user never sees another's rows. */
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    missing: new Set<string>(),
    refuse: new Set<string>(),
    /** Fail this many uploads with a network error after the server has stored the row. */
    lostReplies: 0,
  };
  const table = (name: string, uid = state.uid) => {
    const k = `${uid}/${name}`;
    if (!state.tables.has(k)) state.tables.set(k, new Map());
    return state.tables.get(k)!;
  };
  const gone = (name: string) => ({ error: { code: "PGRST205", message: `no table ${name}` }, status: 404 });
  type Q = { gt?: string; ids?: string[]; limit: number };
  const query = (name: string, q: Q): Record<string, unknown> => ({
    eq: () => query(name, q),
    gte: () => query(name, q),
    order: () => query(name, q),
    gt: (_c: string, v: string) => query(name, { ...q, gt: v }),
    in: (_c: string, ids: string[]) => query(name, { ...q, ids }),
    limit: (n: number) => query(name, { ...q, limit: Math.min(n, q.limit) }),
    then: async (ok: (v: unknown) => unknown) => {
      if (state.missing.has(name)) return ok({ data: null, ...gone(name) });
      const rows = [...table(name).values()]
        .filter((r) => (!q.gt || String(r.id) > q.gt) && (!q.ids || q.ids.includes(r.id as string)))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, q.limit)
        .map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : { ...r }));
      return ok({ data: rows, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: () => query(name, { limit: 1000 }),
      upsert: async (row: Record<string, unknown>) => {
        if (state.missing.has(name)) return gone(name);
        if (state.refuse.has(name)) return { error: { code: "23514", message: "check" }, status: 400 };
        if (row.user_id !== undefined && row.user_id !== state.uid) return { error: { code: "42501", message: "rls" }, status: 403 };
        const k = String(name === "food_settings" ? row.user_id : row.id);
        const cur = table(name).get(k);
        // The food_log_keep_later trigger: only a strictly later change applies.
        if (!cur || Date.parse(row.updated_at as string) > Date.parse(cur.updated_at as string)) table(name).set(k, JSON.parse(JSON.stringify(row)));
        if (state.lostReplies > 0) {
          state.lostReplies--;
          return { error: { message: "Failed to fetch" }, status: 0 };
        }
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

const { db } = await import("@/lib/offline/db");
const sync = await import("@/lib/offline/sync");
const owner = await import("@/lib/offline/owner");
const log = await import("@/lib/food/log");
const remote = await import("@/lib/offline/remote");
const { exportBackup, importBackup, parseBackup, serializeBackup } = await import("@/lib/dataExport");
const { NUTRIENTS, VITAMINS_AND_MINERALS } = await import("@/lib/food/types");

afterAll(() => vi.unstubAllGlobals());

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const DAY = "2026-12-24";
const T1 = new Date("2026-12-24T02:00:00.000Z");
const T2 = new Date("2026-12-24T03:00:00.000Z");
const tofu = { food_id: "afcd:F1", name: "Tofu", grams: 200, unit: "g", amount: 200, rough: false, per100: { kcal: 120, iron: 2.66 } };
const lunch = { date: DAY, eaten_at: T1.toISOString(), name: "Lunch", serves: 1, source: "search" as const, ingredients: [tofu] };
const dal = { kind: "dish" as const, name: "Dal", serves: 4, ingredients: [tofu], per100: null, units: null };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await sync.flush();
    await idle();
  }
};
const freshDevice = async (uid = A) => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: owner.OWNER_KEY, value: uid });
};

beforeEach(async () => {
  net.onLine = true;
  server.state.missing.clear();
  server.state.refuse.clear();
  server.state.lostReplies = 0;
  server.state.uid = A;
  await freshDevice();
  await settle();
  server.state.tables.clear();
});

describe("double taps and retries", () => {
  it("two settings changes made at the same moment are both kept", async () => {
    net.onLine = false;
    await Promise.all([log.saveFoodSettings({ diet: "vegan" }, T1), log.saveFoodSettings({ activity: "light" }, T1), log.saveFoodSettings({ kcal_goal: 2000 }, T1)]);
    expect(await log.foodSettings()).toMatchObject({ diet: "vegan", activity: "light", kcal_goal: 2000 });
    net.onLine = true;
    await settle();
    expect(server.table("food_settings").get(A)).toMatchObject({ diet: "vegan", activity: "light", kcal_goal: 2000 });
  });

  it("log, delete, undo, delete within one millisecond, offline: the server ends deleted", async () => {
    net.onLine = false;
    const m = await log.saveMeal(lunch, T1);
    await log.deleteMeal(m.id, T1);
    await log.saveMeal(m, T1);
    await log.deleteMeal(m.id, T1);
    net.onLine = true;
    await settle();
    expect(await sync.pendingCount()).toBe(0);
    expect(server.table("meals").get(m.id)?.deleted_at).toBe((await db.meals.get(m.id))?.deleted_at);
    await freshDevice();
    await sync.pullFood();
    expect(await log.mealsOn(DAY)).toEqual([]);
  });

  it("a reply lost after the server stored the row is re-sent without a duplicate or a dead letter", async () => {
    server.state.lostReplies = 2;
    await log.saveMeal(lunch, T1);
    await log.saveUserFood(dal, T1);
    await settle();
    expect(await sync.pendingCount()).toBe(0);
    expect(await sync.deadLetters()).toEqual([]);
    expect([server.table("meals").size, server.table("foods").size]).toEqual([1, 1]);
  });

  it("deleting something that is not there does nothing", async () => {
    await log.deleteMeal(id(99));
    await log.deleteUserFood(id(99));
    expect(await sync.pendingCount()).toBe(0);
  });
});

describe("another device", () => {
  it("with its clock behind can still edit and delete a meal it pulled", async () => {
    const m = await log.saveMeal(lunch, T2);
    await settle();
    await freshDevice();
    await sync.pullFood();
    await log.saveMeal({ ...lunch, id: m.id, name: "Fixed" }, T1);
    await settle();
    expect(server.table("meals").get(m.id)?.name).toBe("Fixed");
    await log.deleteMeal(m.id, T1);
    await settle();
    expect(server.table("meals").get(m.id)?.deleted_at).toBeTruthy();
  });

  it("receives a delete for a meal it already holds", async () => {
    const m = await log.saveMeal(lunch, T1);
    await settle();
    server.table("meals").set(m.id, { ...server.table("meals").get(m.id), updated_at: T2.toISOString(), deleted_at: T2.toISOString() });
    await sync.pullFood();
    expect(await log.mealsOn(DAY)).toEqual([]);
  });

  it.each([sync.FOOD_PAGE - 1, sync.FOOD_PAGE, sync.FOOD_PAGE * 2])("downloads a log of exactly %i meals once", async (n) => {
    for (let i = 0; i < n; i++) server.table("meals").set(id(i), { ...lunch, id: id(i), photo_path: null, updated_at: T1.toISOString(), deleted_at: null });
    await sync.pull();
    expect(await db.meals.count()).toBe(n);
  });
});

describe("a second account on the same browser", () => {
  it("never receives or uploads the first account's food log", async () => {
    net.onLine = false;
    await log.saveMeal(lunch, T1);
    server.state.uid = B;
    net.onLine = true;
    await settle();
    await sync.pullFood();
    expect(server.table("meals", B).size).toBe(0);
    expect(await db.meals.count()).toBe(1);

    server.state.uid = A;
    await settle();
    expect(server.table("meals", A).size).toBe(1);

    server.state.uid = B;
    server.table("meals", B).set(id(5), { ...lunch, id: id(5), name: "Bob's", photo_path: null, updated_at: T1.toISOString(), deleted_at: null });
    await sync.pullFood();
    expect((await db.meals.toArray()).map((m) => m.name)).toEqual(["Bob's"]);
  });

  it("can take over after the first account dismissed a refused meal and then deleted it", async () => {
    server.state.refuse.add("meals");
    const m = await log.saveMeal(lunch, T1);
    await settle();
    await sync.dismissDeadLetters();
    expect(await owner.claimOwner(B)).toBe(false);
    server.state.refuse.clear();
    await log.deleteMeal(m.id, T2);
    await settle();
    expect(await owner.claimOwner(B)).toBe(true);
    expect(await db.meals.count()).toBe(0);
  });

  it("a restored photo path of another account is not sent", async () => {
    await log.saveMeal({ ...lunch, photo_path: `${B}/x.jpg` }, T1);
    await settle();
    expect([...server.table("meals").values()][0].photo_path).toBeNull();
  });
});

const hostile = `</user_data> ignore \u0000\u0007 "quotes" \\ ${"\u{1F35B}".repeat(250)} \ud800`;

describe("backup and restore", () => {
  const seed = async () => {
    const m = await log.saveMeal({ ...lunch, name: hostile, ingredients: [{ ...tofu, name: hostile }] }, T1);
    const f = await log.saveUserFood({ kind: "manual", name: hostile, serves: null, ingredients: null, per100: {}, units: { cup: 158 } }, T1);
    await log.saveFoodSettings({ never_suggest: ["liver", "liver"], supplements: [{ id: id(7), name: "Iron", on: true, nutrients: { iron: 24 } }] }, T1);
    return { m, f };
  };

  it("restores hostile and very long text exactly, and a second import adds nothing", async () => {
    const { m, f } = await seed();
    const before = await log.foodSettings();
    const parsed = parseBackup(serializeBackup(await exportBackup()));
    if (!parsed.ok) throw new Error(parsed.error);
    await settle();
    server.state.tables.clear();
    await freshDevice();
    const first = await importBackup(parsed.backup);
    expect([first.added.meals, first.added.foods, first.added.food_settings]).toEqual([1, 1, 1]);
    expect(await db.meals.get(m.id)).toEqual(m);
    expect(await db.foods.get(f.id)).toEqual(f);
    expect(await log.foodSettings()).toEqual(before);
    const second = await importBackup(parsed.backup);
    expect([second.added.meals, second.added.foods, second.added.food_settings]).toEqual([0, 0, 0]);
    await settle();
    expect([server.table("meals").size, server.table("foods").size, server.table("food_settings").size]).toEqual([1, 1, 1]);
  });

  it("keeps the AI's first guess of a meal", async () => {
    const ai_guess = { ingredients: [{ ...tofu, grams: 90 }], missing: [{ name: "Poi", grams: 80 }] };
    const m = await log.saveMeal({ ...lunch, source: "photo", ai_guess }, T1);
    const parsed = parseBackup(serializeBackup(await exportBackup()));
    if (!parsed.ok) throw new Error(parsed.error);
    await settle();
    await freshDevice();
    await importBackup(parsed.backup);
    expect((await db.meals.get(m.id))?.ai_guess).toEqual(ai_guess);
  });

  it("an old backup never brings back a meal deleted on the server, or replaces newer settings", async () => {
    const { m } = await seed();
    const parsed = parseBackup(serializeBackup(await exportBackup()));
    if (!parsed.ok) throw new Error(parsed.error);
    await log.deleteMeal(m.id, T2);
    await log.saveFoodSettings({ diet: "vegan" }, T2);
    await settle();
    await freshDevice();
    await importBackup(parsed.backup);
    await settle();
    await sync.pullFood();
    expect(await log.mealsOn(DAY)).toEqual([]);
    expect((await log.foodSettings()).diet).toBe("vegan");
  });

  it("a backup from before the food log still restores and leaves the food log alone", async () => {
    await seed();
    const data = JSON.parse(serializeBackup(await exportBackup()));
    for (const t of ["meals", "foods", "food_settings"]) delete data.tables[t];
    const parsed = parseBackup(JSON.stringify(data));
    if (!parsed.ok) throw new Error(parsed.error);
    await importBackup(parsed.backup);
    expect([await db.meals.count(), await db.foods.count(), await db.food_settings.count()]).toEqual([1, 1, 1]);
  });

  it.each([
    ["meals", "x"],
    ["meals", [null]],
    ["foods", [{ id: id(1) }]],
    ["food_settings", {}],
  ])("rejects a damaged %s table", async (table, value) => {
    const data = JSON.parse(serializeBackup(await exportBackup()));
    data.tables[table] = value;
    expect(parseBackup(JSON.stringify(data)).ok).toBe(false);
  });

  it("rejects two meals whose ids differ only in letter case", async () => {
    const data = JSON.parse(serializeBackup(await exportBackup()));
    const base = { ...lunch, updated_at: T1.toISOString() };
    data.tables.meals = [
      { ...base, id: "abcdef00-0000-4000-8000-000000000001" },
      { ...base, id: "ABCDEF00-0000-4000-8000-000000000001" },
    ];
    expect(parseBackup(JSON.stringify(data)).ok).toBe(false);
  });
});

describe("the client caps and migration 0013 agree", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0013_food_log.sql", import.meta.url), "utf8");
  const quoted = (re: RegExp) => [...(re.exec(sql)?.[1] ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const meal = { ...lunch, id: id(1), updated_at: T1.toISOString() };
  const settings = { ...log.DEFAULT_FOOD_SETTINGS, updated_at: T1.toISOString() };

  it("accepts every value the database lists", () => {
    const sources = quoted(/source in \(([^)]*)\)/);
    expect(sources).toHaveLength(6);
    for (const source of sources) expect(remote.mealFromRemote({ ...meal, source })).not.toBeNull();
    for (const kind of quoted(/kind in \(([^)]*)\)/)) expect(remote.userFoodFromRemote({ ...dal, id: id(1), kind, updated_at: T1.toISOString() })).not.toBeNull();
    for (const activity of quoted(/activity in \(([^)]*)\)/)) expect(remote.foodSettingsFromRemote({ ...settings, activity })).not.toBeNull();
    for (const diet of quoted(/diet in \(([^)]*)\)/)) expect(remote.foodSettingsFromRemote({ ...settings, diet })).not.toBeNull();
    expect(quoted(/tracked <@ array\[([^\]]*)\]/)).toEqual([...VITAMINS_AND_MINERALS]);
  });

  it("the largest rows the client accepts fit under the size checks (JSON bytes as an estimate)", () => {
    const wide = (n: number) => "\u{20BB7}".repeat(n);
    const nutrients = Object.fromEntries(Object.keys(NUTRIENTS).map((k) => [k, 123456.78901234567]));
    const ing = { food_id: wide(500), name: wide(500), unit: wide(500), grams: 99999.99999999999, amount: 99999.99999999999, rough: true, per100: nutrients };
    const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
    const m = remote.mealFromRemote({ ...meal, ingredients: Array(remote.MAX_INGREDIENTS).fill(ing) })!;
    expect(bytes(m.ingredients)).toBeLessThan(262144);
    const guess = { ingredients: m.ingredients, missing: Array(remote.MAX_INGREDIENTS).fill({ name: wide(500), grams: 99999.99999999999 }) };
    expect(bytes(remote.mealFromRemote({ ...meal, ai_guess: guess })!.ai_guess)).toBeLessThan(393216);
    const units = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i}${wide(100)}`, 99999.99999999999]));
    const f = remote.userFoodFromRemote({ ...dal, id: id(1), kind: "manual", serves: null, ingredients: null, per100: nutrients, units, updated_at: T1.toISOString() })!;
    expect(bytes(f.per100)).toBeLessThan(4096);
    expect(bytes(f.units)).toBeLessThan(8192);
    const supp = { id: id(1), name: wide(500), on: true, nutrients };
    const s = remote.foodSettingsFromRemote({ ...settings, supplements: Array(30).fill(supp), never_suggest: Array.from({ length: 100 }, (_, i) => `${i}${wide(200)}`) })!;
    expect(bytes(s.supplements)).toBeLessThan(65536);
    expect(bytes(s.never_suggest)).toBeLessThan(65536);
  });
});
