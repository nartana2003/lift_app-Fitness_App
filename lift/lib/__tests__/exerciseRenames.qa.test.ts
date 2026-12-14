import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// QA: exercise renames synced between devices (db version 6, migration 0006).
// Tries the cases the builder's tests do not: a stale device upgrading late,
// equal change times, old backups against a newer server, clock skew, a
// double tap. In-memory fake Supabase that mirrors the 0006 trigger
// (an update older than the stored row is ignored; equal or newer applies).

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
  };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const keyOf = (name: string, row: Record<string, unknown>) => (name === "exercise_renames" ? `${row.user_id}|${row.exercise_id}` : String(row.id));
  const query = (name: string): Record<string, unknown> => ({
    eq: () => query(name),
    gte: () => query(name),
    order: () => query(name),
    then: async (ok: (v: unknown) => unknown) => {
      const data = [...table(name).values()].map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : { ...r }));
      return ok({ data, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: () => query(name),
      upsert: async (row: Record<string, unknown>) => {
        const k = keyOf(name, row);
        const cur = table(name).get(k);
        if (name === "exercise_renames" && cur && Date.parse(row.updated_at as string) < Date.parse(cur.updated_at as string)) return { error: null, status: 201 };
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

const { db, LEGACY_RENAMES_KEY } = await import("../offline/db");
const { flush, pendingCount, pullTables } = await import("../offline/sync");
const owner = await import("../offline/owner");
const { renameExercise } = await import("../renames");
const { exportBackup, importBackup, parseBackup } = await import("../dataExport");

afterAll(() => {
  db.close();
  vi.unstubAllGlobals();
});

const UID = server.state.uid;
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await flush();
    await idle();
  }
};
const serverRename = (id: string) => server.table("exercise_renames").get(`${UID}|${id}`);
const putServerRename = (exercise_id: string, name: string | null, updated_at: string) =>
  server.table("exercise_renames").set(`${UID}|${exercise_id}`, { user_id: UID, exercise_id, name, updated_at });

/** The store as an app before version 6 left it, owned by UID. */
async function seedVersion5(legacy: Record<string, string>) {
  db.close();
  await Dexie.delete("lift");
  const old = new Dexie("lift");
  old.version(5).stores({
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
  });
  await old.open();
  await old.table("meta").bulkPut([
    { key: LEGACY_RENAMES_KEY, value: legacy },
    { key: owner.OWNER_KEY, value: UID },
  ]);
  old.close();
  await db.open();
}

beforeEach(async () => {
  if (!db.isOpen()) await db.open();
  await settle();
  server.state.tables.clear();
  net.onLine = true;
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: owner.OWNER_KEY, value: UID });
});

describe("a device that updates late", () => {
  it("its old pre-update name does not overwrite a rename made after the update on another device", async () => {
    // Device A updated earlier, then renamed squat to "Low Bar" a minute ago.
    const aChange = new Date(Date.now() - 60_000).toISOString();
    putServerRename("squat", "Low Bar", aChange);
    // Device B was last opened weeks ago (its local-only name dates from then) and updates now.
    await seedVersion5({ squat: "Back Squat (old)" });
    await settle();
    await pullTables();
    // The newest real change is A's: B's name was set before it, only copied now.
    expect(serverRename("squat")?.name).toBe("Low Bar");
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Low Bar");
  });

  it("its pre-update names still reach the server when the server has none", async () => {
    await seedVersion5({ squat: "Back Squat" });
    await settle();
    expect(serverRename("squat")?.name).toBe("Back Squat");
    expect(await pendingCount()).toBe(0);
  });
});

describe("two devices, one change time", () => {
  it("converge on the same name when both changes carry the same time", async () => {
    const t = "2026-12-01T10:00:00.000Z";
    // This device's name is already on the server ...
    await db.exercise_renames.put({ exercise_id: "squat", name: "Mine", updated_at: t });
    putServerRename("squat", "Mine", t);
    // ... then another device uploads a different name with the same time (the trigger lets an equal time through).
    putServerRename("squat", "Theirs", t);
    await pullTables();
    expect((await db.exercise_renames.get("squat"))?.name).toBe(serverRename("squat")?.name);
  });
});

describe("clock skew and double taps", () => {
  it("a rename made here wins even when another device's clock runs a day ahead", async () => {
    putServerRename("squat", "Future", new Date(Date.now() + 86_400_000).toISOString());
    await pullTables();
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Future");
    await renameExercise("squat", "Mine");
    await settle();
    expect(serverRename("squat")?.name).toBe("Mine");
    await pullTables();
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Mine");
  });

  it("two renames in the same instant keep their order (the second wins everywhere)", async () => {
    await Promise.all([renameExercise("bench", "First"), renameExercise("bench", "Second")]);
    await settle();
    const local = (await db.exercise_renames.get("bench"))!;
    expect(serverRename("bench")?.name).toBe(local.name);
    expect(local.name).toBe("Second");
  });

  it("rename, reset, rename again: the last one sticks on the server and after a pull", async () => {
    await renameExercise("bench", "A");
    await renameExercise("bench", null);
    await renameExercise("bench", "  B  ");
    await settle();
    expect(serverRename("bench")?.name).toBe("B");
    await pullTables();
    expect((await db.exercise_renames.get("bench"))?.name).toBe("B");
  });
});

describe("backups and the server", () => {
  const backupWith = async (tables: Record<string, unknown>, exported_at: string) => {
    const b = await exportBackup(new Date(exported_at));
    return { ...b, exported_at, tables: { ...b.tables, ...tables } } as typeof b;
  };

  it("an old-format backup does not undo a newer name on the server", async () => {
    putServerRename("squat", "Server newer", "2026-12-10T10:00:00.000Z");
    const b = await backupWith({ meta: [{ key: LEGACY_RENAMES_KEY, value: { squat: "From file" } }], exercise_renames: undefined }, "2026-11-01T10:00:00.000Z");
    const parsed = parseBackup(JSON.stringify(b));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    await importBackup(parsed.backup);
    await settle();
    await pullTables();
    expect(serverRename("squat")?.name).toBe("Server newer");
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Server newer");
    expect(await db.meta.get(LEGACY_RENAMES_KEY)).toBeUndefined();
  });

  it("a backup never brings back a name this device has reset", async () => {
    await renameExercise("squat", null);
    const b = await backupWith({ exercise_renames: [{ exercise_id: "squat", name: "From file", updated_at: "2027-01-01T00:00:00.000Z" }] }, "2026-11-01T10:00:00.000Z");
    const parsed = parseBackup(JSON.stringify(b));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    await importBackup(parsed.backup);
    expect((await db.exercise_renames.get("squat"))?.name).toBeNull();
  });

  it("a file with a blank exercise id or a bad time is rejected, not queued", async () => {
    for (const row of [
      { exercise_id: "", name: "X", updated_at: "2026-11-01T00:00:00.000Z" },
      { exercise_id: "squat", name: "X", updated_at: "not a date" },
    ]) {
      const b = await backupWith({ exercise_renames: [row] }, "2026-11-01T10:00:00.000Z");
      expect(parseBackup(JSON.stringify(b)).ok).toBe(false);
    }
    expect(await pendingCount()).toBe(0);
  });

  it("importing the same file twice queues its names once", async () => {
    const b = await backupWith({ exercise_renames: [{ exercise_id: "squat", name: "From file", updated_at: "2026-11-01T00:00:00.000Z" }] }, "2026-11-01T10:00:00.000Z");
    const parsed = parseBackup(JSON.stringify(b));
    if (!parsed.ok) throw new Error(parsed.error);
    net.onLine = false;
    await importBackup(parsed.backup);
    await importBackup(parsed.backup);
    expect((await db.outbox.toArray()).filter((o) => o.table === "exercise_renames")).toHaveLength(1);
  });
});
