import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Independent QA of next_targets sync: races between devices, clocks, malformed
// stored and pulled data, odd ids, Use / Undo / Use, offline finish.

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    calls: [] as string[],
  };
  const PER_KEY: Record<string, string> = { exercise_renames: "exercise_id", exercise_media: "exercise_id", catch_up_weeks: "week", next_targets: "exercise_id" };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const keyOf = (name: string, row: Record<string, unknown>) => (PER_KEY[name] ? `${row.user_id}|${row[PER_KEY[name]]}` : String(row.id));
  const query = (name: string, columns = "*"): Record<string, unknown> => ({
    eq: () => query(name, columns),
    gte: () => query(name, columns),
    order: () => query(name, columns),
    in: () => query(name, columns),
    then: async (ok: (v: unknown) => unknown) => {
      const pick = (r: Record<string, unknown>) => (columns.includes("(") || columns === "*" ? { ...r } : Object.fromEntries(columns.split(",").map((c) => c.trim()).map((c) => [c, r[c]])));
      const data = [...table(name).values()].map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : pick(r)));
      return ok({ data, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: (columns?: string) => query(name, columns),
      upsert: async (row: Record<string, unknown>) => {
        state.calls.push(`upsert ${name}`);
        const k = keyOf(name, row);
        const cur = table(name).get(k);
        if (PER_KEY[name] && cur && Date.parse(row.updated_at as string) <= Date.parse(cur.updated_at as string)) return { error: null, status: 201 };
        table(name).set(k, { ...row });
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

const { db, LEGACY_NEXT_TARGETS_KEY } = await import("../db");
const { flush, pendingCount, pullTables } = await import("../sync");
const owner = await import("../owner");
const { cleanNextTarget, legacyNextTargets, nextTargetFromRemote } = await import("../remote");
const { clearNextTargets, nextTargetFor, nextTargetMap, setNextTarget, undoNextTarget } = await import("../../nextTarget");
const { addExercises, finishWorkout, getActive, startWorkout, toggleSetDone, updateSet } = await import("../../workout");

afterAll(() => vi.unstubAllGlobals());

const UID = server.state.uid;
const LIFT = "Barbell_Squat";
const T = { sets: 3, reps: 8, weight: 55, reason: "r" };
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await flush();
    await idle();
  }
};
const serverRow = (id = LIFT) => server.table("next_targets").get(`${UID}|${id}`);
const putServer = (row: Record<string, unknown>) => server.table("next_targets").set(`${UID}|${row.exercise_id}`, { user_id: UID, ...row });
const at = (s: string) => new Date(s);

async function log(lift = LIFT) {
  await startWorkout();
  await addExercises([lift]);
  const ex = (await getActive())!.exercises[0];
  await updateSet(ex.id, ex.sets[0].id, { weight: 55, reps: 8 });
  await toggleSetDone(ex.id, ex.sets[0].id);
  return finishWorkout();
}

beforeEach(async () => {
  await settle();
  server.state.tables.clear();
  server.state.calls = [];
  net.onLine = true;
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: owner.OWNER_KEY, value: UID });
});

describe("two devices racing", () => {
  it("a clear made later on another device beats a Use here, after pull", async () => {
    const t = await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await settle();
    // Another device cleared it later; the server holds the clear.
    putServer({ exercise_id: LIFT, target: null, updated_at: "2026-12-22T11:00:00.000Z" });
    expect(await pullTables()).toBe(true);
    expect((await db.next_targets.get(LIFT))?.target).toBeNull();
    expect(await nextTargetMap()).toEqual({});
    expect(t.set_at).toBe("2026-12-22T10:00:00.000Z");
  });

  it("a Use made later than a pulled clear wins and uploads", async () => {
    putServer({ exercise_id: LIFT, target: null, updated_at: "2026-12-22T11:00:00.000Z" });
    await pullTables();
    await setNextTarget(LIFT, T, at("2026-12-22T12:00:00Z"));
    await settle();
    expect(serverRow()?.target).toMatchObject(T);
    await pullTables();
    expect(Object.keys(await nextTargetMap())).toEqual([LIFT]);
  });

  it("an older clear arriving from the server does not drop a newer local target", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T12:00:00Z"));
    await settle();
    putServer({ exercise_id: LIFT, target: null, updated_at: "2026-12-22T09:00:00.000Z" });
    // Server trigger would refuse this; model a stale pull anyway.
    await pullTables();
    // The server row is older than the local one, so local stays.
    expect((await db.next_targets.get(LIFT))?.target).not.toBeNull();
  });

  it("a pulled clear while the lift's target was already used in a started workout leaves the workout alone", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await startWorkout();
    await addExercises([LIFT]);
    const before = (await getActive())!.exercises[0].sets.length;
    expect(before).toBe(3);
    putServer({ exercise_id: LIFT, target: null, updated_at: "2026-12-22T11:00:00.000Z" });
    await settle();
    await pullTables();
    expect((await getActive())!.exercises[0].sets.length).toBe(before);
  });

  it("equal times on both devices converge on the server row", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    putServer({ exercise_id: LIFT, target: null, updated_at: "2026-12-22T10:00:00.000Z" });
    // The local write is still queued, so a pull is held back until the queue is empty.
    net.onLine = false;
    expect(await pullTables()).toBe(false);
    net.onLine = true;
    await settle();
    await pullTables();
    expect((await db.next_targets.get(LIFT))?.target).toBeNull();
  });
});

describe("clock behind", () => {
  it("Use with a clock behind the stored row still gets a later time", async () => {
    await db.next_targets.put({ exercise_id: LIFT, target: null, updated_at: "2030-01-01T00:00:00.000Z" });
    const t = await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    expect(Date.parse(t.set_at)).toBe(Date.parse("2030-01-01T00:00:00.000Z") + 1);
    expect((await db.next_targets.get(LIFT))?.updated_at).toBe(t.set_at);
  });

  it("a clear with a clock behind the stored row still gets a later time than the row", async () => {
    const t = await setNextTarget(LIFT, T, at("2030-01-01T00:00:00Z"));
    await clearNextTargets([LIFT], undefined, at("2026-12-22T10:00:00Z"));
    const row = (await db.next_targets.get(LIFT))!;
    expect(row.target).toBeNull();
    expect(Date.parse(row.updated_at)).toBeGreaterThan(Date.parse(t.set_at));
  });

  it("a target set with a skewed future clock is not made stale by a session logged before it", async () => {
    const t = await setNextTarget(LIFT, T, at("2030-01-01T00:00:00Z"));
    const map = await nextTargetMap();
    expect(nextTargetFor(map, LIFT, "2026-12-22T10:00:00.000Z")?.set_at).toBe(t.set_at);
  });
});

describe("Use, Undo, Use", () => {
  it("Undo of the first Use after a second Use does not drop the second", async () => {
    const a = await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await undoNextTarget(LIFT, a.set_at);
    const b = await setNextTarget(LIFT, { ...T, weight: 60 }, at("2026-12-22T10:00:00Z"));
    expect(b.set_at).not.toBe(a.set_at);
    await undoNextTarget(LIFT, a.set_at);
    expect((await db.next_targets.get(LIFT))?.target?.weight).toBe(60);
  });

  it("uploads converge on the last Use even when all three happen in the same millisecond", async () => {
    const now = at("2026-12-22T10:00:00Z");
    const a = await setNextTarget(LIFT, T, now);
    await undoNextTarget(LIFT, a.set_at);
    await setNextTarget(LIFT, { ...T, weight: 70 }, now);
    await settle();
    expect(serverRow()?.target).toMatchObject({ weight: 70 });
    expect(await pendingCount()).toBe(0);
  });

  it("Undo twice is harmless and queues nothing the second time", async () => {
    const a = await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await undoNextTarget(LIFT, a.set_at);
    await settle();
    const n = server.state.calls.length;
    await undoNextTarget(LIFT, a.set_at);
    await settle();
    expect(server.state.calls.length).toBe(n);
  });

  it("clearing a lift that has no row creates no row and queues nothing", async () => {
    await clearNextTargets(["never_used", "never_used"]);
    expect(await db.next_targets.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("duplicate ids in one clear queue one upsert", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await settle();
    await db.outbox.clear();
    await clearNextTargets([LIFT, LIFT, LIFT]);
    expect(await db.outbox.count()).toBe(1);
  });
});

describe("finishWorkout", () => {
  it("offline: the clear and the workout stay queued together, then flush on reconnect", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await settle();
    net.onLine = false;
    const id = await log();
    expect(id).toBeTruthy();
    expect((await db.next_targets.get(LIFT))?.target).toBeNull();
    const tables = (await db.outbox.toArray()).map((o) => o.table);
    expect(tables).toContain("workouts");
    expect(tables).toContain("next_targets");
    expect(serverRow()?.target).toMatchObject(T);
    net.onLine = true;
    await settle();
    expect(serverRow()?.target).toBeNull();
    expect(await pendingCount()).toBe(0);
  });

  it("finishing an empty workout (nothing ticked) keeps the target", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await startWorkout();
    await addExercises([LIFT]);
    const id = await finishWorkout();
    expect(id).toBeNull();
    expect((await db.next_targets.get(LIFT))?.target).toMatchObject(T);
  });

  it("logging one lift leaves another lift's target and row time alone", async () => {
    await setNextTarget("Deadlift", T, at("2026-12-22T10:00:00Z"));
    await log();
    expect((await db.next_targets.get("Deadlift"))?.updated_at).toBe("2026-12-22T10:00:00.000Z");
  });
});

describe("upgrade from v8 with malformed meta", () => {
  async function seed(value: unknown) {
    db.close();
    await Dexie.delete("lift");
    const old = new Dexie("lift");
    old.version(8).stores({
      workouts: "id, started_at",
      workout_exercises: "id, workout_id, exercise_id",
      sets: "id, workout_exercise_id",
      outbox: "++seq",
      active: "key",
      meta: "key",
      measurements: "id, type, date, [type+date]",
      photos: "id, taken_at",
      custom_exercises: "id, name",
      routines: "id, created_at",
      routine_exercises: "id, routine_id",
      planned_days: "id, &date",
      exercise_renames: "exercise_id",
      exercise_media: "exercise_id",
      catch_up_weeks: "week",
    });
    await old.open();
    await old.table("meta").put({ key: LEGACY_NEXT_TARGETS_KEY, value });
    old.close();
    await db.open();
  }

  const good = { ...T, set_at: "2026-12-20T09:00:00.000Z" };

  it.each([
    ["null", null],
    ["a string", "squat"],
    ["a number", 7],
    ["an array", [good]],
    ["an empty object", {}],
    ["true", true],
  ])("meta value %s upgrades without error and leaves no rows or queue", async (_n, v) => {
    await seed(v);
    expect(await db.next_targets.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.meta.get(LEGACY_NEXT_TARGETS_KEY)).toBeUndefined();
    expect(db.verno).toBe(10);
  });

  it("keeps the good entries and drops each kind of bad one", async () => {
    await seed({
      good,
      nan: { ...good, sets: NaN },
      frac: { ...good, sets: 2.5 },
      zero: { ...good, sets: 0 },
      big: { ...good, sets: 21 },
      neg: { ...good, weight: -1 },
      inf: { ...good, weight: Infinity },
      str: { ...good, reps: "8" },
      noReason: { sets: 3, reps: 8, weight: 5, set_at: good.set_at },
      badTime: { ...good, set_at: "yesterday" },
      numTime: { ...good, set_at: 5 },
      nul: null,
      arr: [good],
      "": good,
    });
    const ids = (await db.next_targets.toArray()).map((r) => r.exercise_id).sort();
    // The empty id is the one the server rejects (check exercise_id <> ''): it must not be queued.
    expect(ids).toEqual(["good"]);
    expect((await db.outbox.toArray()).map((o) => o.row.exercise_id)).toEqual(["good"]);
  });

  it("a hostile key such as __proto__ does not pollute and is handled", async () => {
    const value = JSON.parse(`{"__proto__": ${JSON.stringify(good)}, "constructor": ${JSON.stringify(good)}}`);
    await seed(value);
    expect(({} as Record<string, unknown>).sets).toBeUndefined();
    const map = await nextTargetMap();
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    expect(nextTargetFor(map, "constructor", undefined)?.sets).toBe(3);
  });

  it("a very large legacy map upgrades", async () => {
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 3000; i++) big[`ex_${i}`] = { ...good, set_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() };
    await seed(big);
    expect(await db.next_targets.count()).toBe(3000);
    expect(await db.outbox.count()).toBe(3000);
    await db.outbox.clear();
  });
});

describe("pull of rows with bad shapes", () => {
  const ok = { ...T, set_at: "2026-12-22T10:00:00.000Z" };
  const row = (o: Record<string, unknown>) => nextTargetFromRemote({ exercise_id: LIFT, updated_at: "2026-12-22T10:00:00Z", target: ok, ...o });

  it.each([
    ["target a string", { target: "x" }],
    ["target an array", { target: [ok] }],
    ["target a number", { target: 4 }],
    ["target false", { target: false }],
    ["target 0", { target: 0 }],
    ["target empty string", { target: "" }],
    ["target {}", { target: {} }],
    ["target bad set_at", { target: { ...ok, set_at: "nope" } }],
    ["updated_at missing", { updated_at: undefined }],
    ["updated_at a number", { updated_at: 12 }],
    ["updated_at garbage", { updated_at: "x" }],
    ["exercise_id empty", { exercise_id: "" }],
    ["exercise_id a number", { exercise_id: 5 }],
    ["exercise_id null", { exercise_id: null }],
    ["sets as a numeric string", { target: { ...ok, sets: "3" } }],
  ])("%s is ignored, never taken as a clear", (_n, o) => {
    expect(row(o)).toBeNull();
  });

  it("a bad row from the server leaves a good local target in place", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await settle();
    putServer({ exercise_id: LIFT, target: "garbage", updated_at: "2027-01-01T00:00:00.000Z" });
    putServer({ exercise_id: "other", target: { sets: 1 }, updated_at: "2027-01-01T00:00:00.000Z" });
    putServer({ exercise_id: "", target: null, updated_at: "2027-01-01T00:00:00.000Z" });
    expect(await pullTables()).toBe(true);
    expect((await db.next_targets.get(LIFT))?.target).toMatchObject(T);
    expect(await db.next_targets.count()).toBe(1);
  });

  it("extra fields on a server target are stripped", () => {
    const r = row({ target: { ...ok, evil: "<script>", held: "yes", timeOff: true } });
    expect(r?.target).toEqual({ ...ok, timeOff: true });
  });

  it("updated_at is normalised so text and time compare alike", () => {
    expect(row({ updated_at: "2026-12-22T12:00:00+02:00" })?.updated_at).toBe("2026-12-22T10:00:00.000Z");
  });

  it("a pulled target and a clear for odd exercise ids land under the right key", async () => {
    for (const id of ["a|b", "Ünï cödé", "__proto__", "constructor", "with space", "x".repeat(500)]) {
      putServer({ exercise_id: id, target: ok, updated_at: "2026-12-22T10:00:00.000Z" });
    }
    await pullTables();
    const map = await nextTargetMap();
    for (const id of ["a|b", "Ünï cödé", "constructor", "with space", "x".repeat(500)]) expect(nextTargetFor(map, id, undefined)?.sets).toBe(3);
    expect(nextTargetFor(map, "toString", undefined)).toBeNull();
  });
});

describe("odd local values", () => {
  it("a huge reason is stored locally; cleanNextTarget has no length cap (server limit 8192 bytes)", () => {
    const t = cleanNextTarget({ ...T, reason: "r".repeat(100_000), set_at: "2026-12-22T10:00:00.000Z" });
    // Finding if this is non-null: the client would send a row the server check rejects.
    expect(t === null || t.reason.length <= 4000).toBe(true);
  });

  it("a target of non-object kinds cleans to null", () => {
    for (const v of [undefined, null, 1, "s", [], [T], true, () => 1]) expect(cleanNextTarget(v)).toBeNull();
  });

  it("a target with sets beyond the limit is not sent as a clear of a still-shown local target", async () => {
    // Use refuses it, so nothing is stored or queued that the server would read as a clear.
    await expect(setNextTarget(LIFT, { ...T, sets: 25 }, at("2026-12-22T10:00:00Z"))).rejects.toThrow("Not a usable next target");
    await settle();
    expect(await db.next_targets.get(LIFT)).toBeUndefined();
    expect(serverRow()).toBeUndefined();
  });

  it("legacyNextTargets tolerates getters-free weird input", () => {
    expect(legacyNextTargets(Object.create(null))).toEqual([]);
    expect(legacyNextTargets(new Map())).toEqual([]);
  });
});

describe("account switch with an unsent target", () => {
  it("another account does not take the device over while a target is unsent", async () => {
    net.onLine = false;
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await db.meta.put({ key: owner.OWNER_KEY, value: "22222222-2222-4222-8222-222222222222" });
    expect(await owner.claimOwner(UID)).toBe(false);
    expect((await db.next_targets.get(LIFT))?.target).toMatchObject(T);
  });

  it("after the flush the takeover clears targets and does not leak them to the next account", async () => {
    await setNextTarget(LIFT, T, at("2026-12-22T10:00:00Z"));
    await settle();
    await db.meta.put({ key: owner.OWNER_KEY, value: "22222222-2222-4222-8222-222222222222" });
    expect(await owner.claimOwner(UID)).toBe(true);
    expect(await db.next_targets.count()).toBe(0);
  });
});
