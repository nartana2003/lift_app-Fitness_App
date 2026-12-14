import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise pictures sync (exercise_media, migration 0007): upload, removals,
// the later change wins on pull, a server without 0007 never blocks the rest
// of sync (renames included), and account switches. In-memory fake Supabase
// only (the real trigger, checks and RLS are covered by
// tests/integration/media.itest.ts).

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    /** Tables the server does not have (migration not applied). */
    missing: new Set<string>(),
    /** Writes to these tables fail with this error. */
    failing: new Map<string, { code: string; message: string; status: number }>(),
    calls: [] as string[],
    /** Reads, as "table|columns|ids filtered on" (ids only for an .in() filter). */
    selects: [] as string[],
    /** .in() reads of these tables fail. */
    failingIn: new Set<string>(),
  };
  const PER_EXERCISE = ["exercise_renames", "exercise_media"];
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const keyOf = (name: string, row: Record<string, unknown>) => (PER_EXERCISE.includes(name) ? `${row.user_id}|${row.exercise_id}` : String(row.id));
  const missing = (name: string) => ({ error: { code: "PGRST205", message: `Could not find the table 'public.${name}'` }, status: 404 });
  const query = (name: string, columns = "*", inFilter?: [string, string[]]): Record<string, unknown> => ({
    eq: () => query(name, columns, inFilter),
    gte: () => query(name, columns, inFilter),
    order: () => query(name, columns, inFilter),
    in: (col: string, vals: string[]) => query(name, columns, [col, vals]),
    then: async (ok: (v: unknown) => unknown) => {
      state.selects.push(`${name}|${columns}|${inFilter ? inFilter[1].join(",") : ""}`);
      if (state.missing.has(name)) return ok({ data: null, ...missing(name) });
      if (inFilter && state.failingIn.has(name)) return ok({ data: null, error: { code: "", message: "bad gateway" }, status: 502 });
      let rows = [...table(name).values()];
      if (inFilter) rows = rows.filter((r) => inFilter[1].includes(r[inFilter[0]] as string));
      // Only the asked columns come back, as from PostgREST (the joined workout children aside).
      const pick = (r: Record<string, unknown>) => (columns.includes("(") || columns === "*" ? { ...r } : Object.fromEntries(columns.split(",").map((c) => c.trim()).map((c) => [c, r[c]])));
      const data = rows.map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : pick(r)));
      return ok({ data, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: (columns?: string) => query(name, columns),
      upsert: async (row: Record<string, unknown>) => {
        state.calls.push(`upsert ${name}`);
        if (state.missing.has(name)) return missing(name);
        const fail = state.failing.get(name);
        if (fail) return { error: { code: fail.code, message: fail.message }, status: fail.status };
        const k = keyOf(name, row);
        const cur = table(name).get(k);
        // Mirrors the 0006 / 0007 triggers: only a newer change replaces the stored row (a tie keeps it).
        if (PER_EXERCISE.includes(name) && cur && Date.parse(row.updated_at as string) <= Date.parse(cur.updated_at as string)) return { error: null, status: 201 };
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

const { db } = await import("../db");
const { deadLetterKey, deadLetters, dismissDeadLetters, dismissedCount, enqueue, flush, pendingCount, pull, pullTables } = await import("../sync");
const owner = await import("../owner");
const { removeExerciseMedia, saveExerciseMedia } = await import("../../exerciseMedia");
const { renameExercise } = await import("../../renames");

afterAll(() => vi.unstubAllGlobals());

const UID = server.state.uid;
const OTHER = "22222222-2222-4222-8222-222222222222";
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const COVER = "https://p16.tiktokcdn.com/cover.jpg";
const TIKTOK = "https://www.tiktok.com/@coach/video/123";
const noFetch = async () => null;
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await flush();
    await idle();
  }
};
const serverMedia = (exercise_id: string) => server.table("exercise_media").get(`${UID}|${exercise_id}`);
const putServerMedia = (exercise_id: string, fields: Record<string, unknown>, updated_at: string) =>
  server.table("exercise_media").set(`${UID}|${exercise_id}`, { user_id: UID, exercise_id, photo: null, thumbnail_url: null, video_url: null, ...fields, updated_at });
const w = (id: string) => ({ id, started_at: new Date(Date.now() - 86400_000).toISOString(), ended_at: null, notes: null, routine_id: null });

beforeEach(async () => {
  await settle();
  server.state.tables.clear();
  server.state.missing.clear();
  server.state.failing.clear();
  server.state.calls = [];
  server.state.selects = [];
  server.state.failingIn.clear();
  net.onLine = true;
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: owner.OWNER_KEY, value: UID });
});

describe("upload", () => {
  it("sends the photo and link with the user's id and the change time", async () => {
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: TIKTOK }, noFetch);
    await settle();
    const local = (await db.exercise_media.get("squat"))!;
    expect(serverMedia("squat")).toEqual({ user_id: UID, exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: TIKTOK, updated_at: local.updated_at });
    expect(await pendingCount()).toBe(0);
  });

  it("sends a removal as a row with nothing in it, never a delete", async () => {
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    await removeExerciseMedia("squat");
    await settle();
    expect(serverMedia("squat")).toMatchObject({ photo: null, thumbnail_url: null, video_url: null });
    expect(server.state.calls.every((c) => c.startsWith("upsert"))).toBe(true);
  });

  it("a picture added offline is kept here and sent once back online", async () => {
    net.onLine = false;
    await saveExerciseMedia("custom-abc", { photo: PHOTO, video_url: null }, noFetch);
    await settle();
    expect(serverMedia("custom-abc")).toBeUndefined();
    expect((await db.exercise_media.get("custom-abc"))?.photo).toBe(PHOTO);
    net.onLine = true;
    await settle();
    expect(serverMedia("custom-abc")?.photo).toBe(PHOTO);
  });

  it("never sends an unsafe link or image, even from a forged queue item", async () => {
    await enqueue([
      {
        table: "exercise_media",
        op: "upsert",
        row: { exercise_id: "squat", photo: "data:text/html;base64,PHNjcmlwdD4=", thumbnail_url: "http://x.test/a.jpg", video_url: "javascript:alert(1)", updated_at: "2026-12-01T10:00:00.000Z" },
      },
    ]);
    await settle();
    expect(serverMedia("squat")).toMatchObject({ photo: null, thumbnail_url: null, video_url: null });
  });
});

describe("a server without migration 0007", () => {
  it("keeps pictures queued, sends everything else (renames too), and dead-letters nothing", async () => {
    server.state.missing.add("exercise_media");
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    await renameExercise("squat", "Back Squat");
    await enqueue([{ table: "workouts", op: "upsert", row: w("w1") }]);
    await settle();
    expect(server.table("workouts").has("w1")).toBe(true);
    expect(server.table("exercise_renames").get(`${UID}|squat`)?.name).toBe("Back Squat");
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["exercise_media"]);
    expect(await deadLetters()).toEqual([]);
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
  });

  it("pictures still sync when only the renames table is missing", async () => {
    server.state.missing.add("exercise_renames");
    await renameExercise("squat", "Back Squat");
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    await settle();
    expect(serverMedia("squat")?.photo).toBe(PHOTO);
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["exercise_renames"]);
  });

  it("still pulls other devices' changes while pictures wait", async () => {
    server.state.missing.add("exercise_media");
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    server.table("workouts").set("w2", w("w2"));
    server.table("measurements").set("m1", { id: "m1", type: "body_weight", value: 80, date: "2026-12-01" });
    await pull();
    expect(await db.workouts.get("w2")).toBeTruthy();
    expect(await db.measurements.get("m1")).toBeTruthy();
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
  });

  it("uploads the waiting pictures, in order, once the migration is applied", async () => {
    server.state.missing.add("exercise_media");
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    await removeExerciseMedia("squat");
    await settle();
    expect(await pendingCount()).toBe(2);
    server.state.missing.clear();
    await settle();
    expect(serverMedia("squat")?.photo).toBeNull();
    expect(await pendingCount()).toBe(0);
  });
});

describe("retryable and permanent picture errors", () => {
  it("a retryable error keeps pictures queued in order and still sends the rest", async () => {
    server.state.failing.set("exercise_media", { code: "", message: "bad gateway", status: 502 });
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    await saveExerciseMedia("squat", { photo: null, video_url: TIKTOK }, noFetch);
    await enqueue([{ table: "workouts", op: "upsert", row: w("w4") }]);
    await settle();
    expect(server.table("workouts").has("w4")).toBe(true);
    expect((await db.outbox.orderBy("seq").toArray()).map((o) => o.table)).toEqual(["exercise_media", "exercise_media"]);
    server.state.failing.clear();
    await settle();
    expect(serverMedia("squat")).toMatchObject({ photo: null, video_url: TIKTOK });
  });

  it("a permanent rejection dead-letters only the picture; dismissing it never blocks a takeover", async () => {
    server.state.failing.set("exercise_media", { code: "23514", message: "check", status: 400 });
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    await enqueue([{ table: "workouts", op: "upsert", row: w("w5") }]);
    await settle();
    expect(server.table("workouts").has("w5")).toBe(true);
    const letters = await deadLetters();
    expect(letters.map((d) => d.table)).toEqual(["exercise_media"]);
    expect(deadLetterKey(letters[0]).startsWith("exercise_media|upsert|squat|")).toBe(true);
    expect(await dismissDeadLetters()).toBe(1);
    expect(await dismissedCount()).toBe(0);
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    expect(await owner.claimOwner(UID)).toBe(true);
  });

  it("a later change of the same exercise drops the old letter", async () => {
    server.state.failing.set("exercise_media", { code: "23514", message: "check", status: 400 });
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    await settle();
    expect(await deadLetters()).toHaveLength(1);
    server.state.failing.clear();
    await removeExerciseMedia("squat");
    await settle();
    expect(await deadLetters()).toEqual([]);
  });
});

describe("pull", () => {
  it("brings another device's pictures and removals to a new device", async () => {
    putServerMedia("squat", { photo: PHOTO, video_url: TIKTOK }, "2026-12-01T10:00:00+00:00");
    putServerMedia("bench", {}, "2026-12-01T10:00:00+00:00");
    await pullTables();
    expect(await db.exercise_media.get("squat")).toEqual({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: TIKTOK, updated_at: "2026-12-01T10:00:00.000Z" });
    expect((await db.exercise_media.get("bench"))?.photo).toBeNull();
  });

  it("the later change wins, a removal included, and an older one never comes back", async () => {
    await db.exercise_media.put({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: null, updated_at: "2026-12-01T10:00:00.000Z" });
    putServerMedia("squat", {}, "2026-12-02T10:00:00+00:00");
    await pullTables();
    expect((await db.exercise_media.get("squat"))?.photo).toBeNull();

    await db.exercise_media.put({ exercise_id: "bench", photo: null, thumbnail_url: null, video_url: null, updated_at: "2026-12-03T10:00:00.000Z" });
    putServerMedia("bench", { photo: PHOTO }, "2026-12-01T10:00:00+00:00");
    await pullTables();
    expect((await db.exercise_media.get("bench"))?.photo).toBeNull();
  });

  it("drops unsafe fields from the server", async () => {
    putServerMedia("squat", { photo: "data:image/svg+xml;base64,PHN2Zz4=", thumbnail_url: COVER, video_url: "javascript:alert(1)" }, "2026-12-01T10:00:00+00:00");
    await pullTables();
    expect(await db.exercise_media.get("squat")).toMatchObject({ photo: null, thumbnail_url: COVER, video_url: null });
  });

  it("a newer picture still waiting to upload is kept, and wins on the server too", async () => {
    server.state.missing.add("exercise_media");
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    server.state.missing.clear();
    putServerMedia("squat", { video_url: TIKTOK }, "2026-01-01T00:00:00+00:00");
    await pullTables();
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
    await settle();
    expect(serverMedia("squat")?.photo).toBe(PHOTO);
  });

  const MEDIA_COLUMNS = "exercise_id, photo, thumbnail_url, video_url, updated_at";
  const mediaReads = () => server.state.selects.filter((q) => q.startsWith("exercise_media|"));

  it("downloads photos only for rows changed on the server: none when nothing changed", async () => {
    putServerMedia("squat", { photo: PHOTO }, "2026-12-01T10:00:00+00:00");
    putServerMedia("bench", { video_url: TIKTOK }, "2026-12-01T10:00:00+00:00");
    await pullTables();
    expect(mediaReads()).toEqual(["exercise_media|exercise_id, updated_at|", `exercise_media|${MEDIA_COLUMNS}|squat,bench`]);

    server.state.selects = [];
    await pullTables();
    expect(mediaReads()).toEqual(["exercise_media|exercise_id, updated_at|"]);

    putServerMedia("bench", { photo: PHOTO }, "2026-12-02T10:00:00+00:00");
    server.state.selects = [];
    await pullTables();
    expect(mediaReads()).toEqual(["exercise_media|exercise_id, updated_at|", `exercise_media|${MEDIA_COLUMNS}|bench`]);
    expect((await db.exercise_media.get("bench"))?.photo).toBe(PHOTO);
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
  });

  it("compares each row's own change time, so a device whose clock runs ahead still gets older rows it lacks", async () => {
    await db.exercise_media.put({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: null, updated_at: "2027-06-01T10:00:00.000Z" });
    putServerMedia("squat", {}, "2026-12-01T10:00:00+00:00");
    putServerMedia("bench", { video_url: TIKTOK }, "2026-12-01T10:00:00+00:00");
    await pullTables();
    expect(mediaReads()[1]).toBe(`exercise_media|${MEDIA_COLUMNS}|bench`);
    expect((await db.exercise_media.get("bench"))?.video_url).toBe(TIKTOK);
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
  });

  it("asks for many rows in batches and brings them all", async () => {
    const { MEDIA_BATCH } = await import("../sync");
    const ids = Array.from({ length: MEDIA_BATCH * 2 + 1 }, (_, i) => `custom-${i}`);
    for (const id of ids) putServerMedia(id, { video_url: TIKTOK }, "2026-12-01T10:00:00+00:00");
    await pullTables();
    const batches = mediaReads().slice(1).map((q) => q.split("|")[2].split(","));
    expect(batches.map((b) => b.length)).toEqual([MEDIA_BATCH, MEDIA_BATCH, 1]);
    expect(batches.flat()).toEqual(ids);
    expect(await db.exercise_media.count()).toBe(ids.length);
  });

  it("a failed photo download applies no picture but the other tables still apply", async () => {
    server.state.failingIn.add("exercise_media");
    putServerMedia("squat", { photo: PHOTO }, "2026-12-01T10:00:00+00:00");
    server.table("measurements").set("m1", { id: "m1", type: "body_weight", value: 80, date: "2026-12-01" });
    await pullTables();
    expect(await db.exercise_media.count()).toBe(0);
    expect(await db.measurements.get("m1")).toBeTruthy();
    server.state.failingIn.clear();
    await pullTables();
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
  });

  it("without the pictures table the other tables still apply", async () => {
    server.state.missing.add("exercise_media");
    server.table("measurements").set("m1", { id: "m1", type: "body_weight", value: 80, date: "2026-12-01" });
    await pullTables();
    expect(await db.measurements.get("m1")).toBeTruthy();
  });
});

describe("account switch", () => {
  it("another account taking the device over clears the previous account's pictures", async () => {
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await db.exercise_media.put({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: null, updated_at: "2026-12-01T10:00:00.000Z" });
    expect(await owner.claimOwner(UID)).toBe(true);
    expect(await db.exercise_media.count()).toBe(0);
  });

  it("a picture not yet uploaded keeps the device with its account", async () => {
    net.onLine = false;
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, noFetch);
    expect(await owner.claimOwner(UID)).toBe(false);
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
  });
});
