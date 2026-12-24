import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  db,
  type CustomExerciseRow,
  type MeasurementRow,
  type PlannedDayRow,
  type RoutineExerciseRow,
  type RoutineRow,
  type SetRow,
  type WorkoutExerciseRow,
  type WorkoutRow,
} from "../offline/db";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupCounts,
  backupFilename,
  blobToDataUrl,
  dataUrlToBlob,
  exportBackup,
  importBackup,
  parseBackup,
  serializeBackup,
  type Backup,
} from "../dataExport";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

const workout = (id: string, o: Partial<WorkoutRow> = {}): WorkoutRow => ({
  id,
  started_at: "2026-10-01T10:00:00.000Z",
  ended_at: "2026-10-01T11:00:00.000Z",
  notes: null,
  routine_id: null,
  ...o,
});
const we = (id: string, workout_id: string, o: Partial<WorkoutExerciseRow> = {}): WorkoutExerciseRow => ({
  id,
  workout_id,
  exercise_id: "barbell-bench-press",
  position: 0,
  ...o,
});
const set = (id: string, workout_exercise_id: string, o: Partial<SetRow> = {}): SetRow => ({
  id,
  workout_exercise_id,
  set_no: 1,
  reps: 8,
  weight: 80,
  is_warmup: false,
  rir: 2,
  completed_at: "2026-10-01T10:10:00.000Z",
  ...o,
});
const measurement = (id: string, o: Partial<MeasurementRow> = {}): MeasurementRow => ({
  id,
  type: "body_weight",
  value: 80.5,
  date: "2026-10-01",
  ...o,
});
const routine = (id: string, o: Partial<RoutineRow> = {}): RoutineRow => ({
  id,
  name: "Push",
  day_label: "Mon",
  source: "manual",
  kind: "routine",
  source_url: null,
  platform: null,
  thumbnail_url: null,
  creator: null,
  notes: null,
  created_at: "2026-09-01T00:00:00.000Z",
  ...o,
});
const routineEx = (id: string, routine_id: string): RoutineExerciseRow => ({
  id,
  routine_id,
  exercise_id: "barbell-bench-press",
  position: 0,
  target_sets: 3,
  target_reps: "8-12",
});
const day = (id: string, date: string, o: Partial<PlannedDayRow> = {}): PlannedDayRow => ({
  id,
  date,
  routine_id: null,
  status: "planned",
  workout_id: null,
  skip_reason: null,
  skip_note: null,
  moved_to: null,
  moved_from: null,
  created_at: "2026-09-30T00:00:00.000Z",
  ...o,
});
const custom = (id: string, name: string): CustomExerciseRow => ({
  id,
  name,
  muscle_groups: ["chest"],
  secondary_groups: [],
  equipment: "Other",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "https://www.tiktok.com/search?q=x",
  custom: true,
});

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 255]);

async function seed() {
  await db.workouts.bulkPut([workout("w1"), workout("w2", { notes: "Heavy day", routine_id: "r1" })]);
  await db.workout_exercises.bulkPut([we("we1", "w1"), we("we2", "w2", { position: 1 })]);
  await db.sets.bulkPut([set("s1", "we1"), set("s2", "we1", { set_no: 2, is_warmup: true, rir: null }), set("s3", "we2")]);
  await db.measurements.bulkPut([measurement("m1"), measurement("m2", { type: "waist", value: 82, date: "2026-10-02" })]);
  await db.photos.put({ id: "p1", taken_at: "2026-10-01T09:00:00.000Z", pose: "front", blob: new Blob([PNG], { type: "image/png" }) });
  await db.custom_exercises.put(custom("custom-1", "Cable Fly Variant"));
  await db.routines.put(routine("r1"));
  await db.routine_exercises.put(routineEx("re1", "r1"));
  await db.planned_days.put(day("d1", "2026-10-03", { routine_id: "r1" }));
  await db.meta.bulkPut([
    { key: "settings", value: { unit: "lb", weekStart: 0 } },
    { key: "favorites", value: ["barbell-bench-press"] },
    { key: "lyfta_key", value: "secret-key" },
    { key: "lastPull", value: "2026-10-01T00:00:00.000Z" },
  ]);
  await db.active.put({ key: "active", id: "a1", started_at: "2026-10-05T10:00:00.000Z", routine_id: null, name: null, exercises: [] });
  await db.outbox.add({ table: "workouts", op: "upsert", row: { id: "w1" }, created_at: "2026-10-01T00:00:00.000Z" });
}

const clearAll = () => Promise.all(db.tables.map((t) => t.clear()));

/** Export, then go through JSON text exactly as the file would. */
async function exportedText() {
  return serializeBackup(await exportBackup(new Date("2026-10-16T12:00:00.000Z")));
}

function parsed(text: string): Backup {
  const r = parseBackup(text);
  if (!r.ok) throw new Error(r.error);
  return r.backup;
}

describe("photo encoding", () => {
  it("round-trips bytes and type through a data URL", async () => {
    const url = await blobToDataUrl(new Blob([PNG], { type: "image/png" }));
    expect(url.startsWith("data:image/png;base64,")).toBe(true);
    const back = dataUrlToBlob(url);
    expect(back.type).toBe("image/png");
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(PNG);
  });

  it("refuses anything that is not an image data URL", () => {
    expect(() => dataUrlToBlob("data:text/html;base64,PGI+")).toThrow();
    expect(() => dataUrlToBlob("https://example.com/a.png")).toThrow();
  });
});

describe("export", () => {
  it("names the file by local date", () => {
    expect(backupFilename(new Date(2026, 0, 5, 23, 30))).toBe("lift-backup-2026-01-05.json");
  });

  it("includes every data table, and leaves out the outbox, the active workout and secrets", async () => {
    await seed();
    const b = await exportBackup(new Date("2026-10-16T12:00:00.000Z"));
    expect(b.format).toBe(BACKUP_FORMAT);
    expect(b.version).toBe(BACKUP_VERSION);
    expect(b.exported_at).toBe("2026-10-16T12:00:00.000Z");
    expect(backupCounts(b)).toEqual({
      workouts: 2,
      workout_exercises: 2,
      sets: 3,
      measurements: 2,
      photos: 1,
      custom_exercises: 1,
      routines: 1,
      routine_exercises: 1,
      planned_days: 1,
      // No exercise pictures, Catch up weeks or food log in this seed.
      exercise_media: 0,
      catch_up_weeks: 0,
      meals: 0,
      foods: 0,
      food_settings: 0,
      meal_photos: 0,
      meta: 2,
    });
    expect(b.tables.meta.map((m) => m.key).sort()).toEqual(["favorites", "settings"]);
    expect(Object.keys(b.tables)).not.toContain("outbox");
    expect(Object.keys(b.tables)).not.toContain("active");
    expect(serializeBackup(b)).not.toContain("secret-key");
  });
});

describe("round trip", () => {
  it("restores every row exactly after wiping the device", async () => {
    await seed();
    const before = {
      workouts: await db.workouts.toArray(),
      workout_exercises: await db.workout_exercises.toArray(),
      sets: await db.sets.toArray(),
      measurements: await db.measurements.toArray(),
      custom_exercises: await db.custom_exercises.toArray(),
      routines: await db.routines.toArray(),
      routine_exercises: await db.routine_exercises.toArray(),
      planned_days: await db.planned_days.toArray(),
    };
    const text = await exportedText();
    await clearAll();

    const summary = await importBackup(parsed(text));
    expect(summary.added.workouts).toBe(2);
    expect(summary.added.sets).toBe(3);
    expect(summary.added.photos).toBe(1);
    expect(summary.added.meta).toBe(2);
    expect(Object.values(summary.skipped).every((n) => n === 0)).toBe(true);

    expect(await db.workouts.toArray()).toEqual(before.workouts);
    expect(await db.workout_exercises.toArray()).toEqual(before.workout_exercises);
    expect(await db.sets.toArray()).toEqual(before.sets);
    expect(await db.measurements.toArray()).toEqual(before.measurements);
    expect(await db.custom_exercises.toArray()).toEqual(before.custom_exercises);
    expect(await db.routines.toArray()).toEqual(before.routines);
    expect(await db.routine_exercises.toArray()).toEqual(before.routine_exercises);
    expect(await db.planned_days.toArray()).toEqual(before.planned_days);
    expect((await db.meta.get("settings"))?.value).toEqual({ unit: "lb", weekStart: 0 });
    expect(await db.meta.get("lyfta_key")).toBeUndefined();

    const photo = (await db.photos.get("p1"))!;
    expect(photo.pose).toBe("front");
    expect(photo.blob.type).toBe("image/png");
    expect(new Uint8Array(await photo.blob.arrayBuffer())).toEqual(PNG);
  });

  it("queues restored rows for sync (custom exercises without the local marker)", async () => {
    await seed();
    const text = await exportedText();
    await clearAll();
    await importBackup(parsed(text));
    const out = await db.outbox.toArray();
    const ids = (table: string) => out.filter((o) => o.table === table).map((o) => o.row.id).sort();
    expect(out.every((o) => o.op === "upsert")).toBe(true);
    expect(ids("workouts")).toEqual(["w1", "w2"]);
    expect(ids("sets")).toEqual(["s1", "s2", "s3"]);
    expect(ids("measurements")).toEqual(["m1", "m2"]);
    expect(ids("planned_days")).toEqual(["d1"]);
    const ex = out.find((o) => o.table === "exercises")!;
    expect(ex.row.id).toBe("custom-1");
    expect("custom" in ex.row).toBe(false);
  });

  it("is idempotent: importing the same file again adds nothing and queues nothing", async () => {
    await seed();
    const text = await exportedText();
    await clearAll();
    await importBackup(parsed(text));
    const counts = { w: await db.workouts.count(), s: await db.sets.count(), p: await db.photos.count(), o: await db.outbox.count() };

    const again = await importBackup(parsed(text));
    expect(Object.values(again.added).every((n) => n === 0)).toBe(true);
    expect(again.skipped.workouts).toBe(2);
    expect(again.skipped.sets).toBe(3);
    expect({ w: await db.workouts.count(), s: await db.sets.count(), p: await db.photos.count(), o: await db.outbox.count() }).toEqual(counts);
  });
});

describe("import never overwrites or deletes local data", () => {
  it("keeps a locally edited row and does not add backup sets under a local workout", async () => {
    await seed();
    const text = await exportedText();
    // After the export, the user edits w1's notes and deletes one of its sets.
    await db.workouts.update("w1", { notes: "edited locally" });
    await db.sets.delete("s2");

    const summary = await importBackup(parsed(text));
    expect((await db.workouts.get("w1"))!.notes).toBe("edited locally");
    expect(await db.sets.get("s2")).toBeUndefined();
    expect(summary.added.sets).toBe(0);
    expect(summary.skipped.sets).toBe(3);
  });

  it("keeps rows that are not in the file", async () => {
    await db.workouts.put(workout("local-only"));
    const text = serializeBackup({
      format: BACKUP_FORMAT,
      version: 1,
      exported_at: "2026-10-16T12:00:00.000Z",
      tables: { workouts: [workout("w9")] } as Backup["tables"],
    });
    await importBackup(parsed(text));
    expect((await db.workouts.toArray()).map((w) => w.id).sort()).toEqual(["local-only", "w9"]);
  });

  it("keeps a local measurement for the same type and day, and a local plan for the same date", async () => {
    await db.measurements.put(measurement("local-m", { value: 79 }));
    await db.planned_days.put(day("local-d", "2026-10-03", { status: "skipped", skip_reason: "sick" }));
    const text = serializeBackup({
      format: BACKUP_FORMAT,
      version: 1,
      exported_at: "2026-10-16T12:00:00.000Z",
      tables: {
        measurements: [measurement("file-m", { value: 81 }), measurement("file-m2", { date: "2026-10-04" })],
        planned_days: [day("file-d", "2026-10-03"), day("file-d2", "2026-10-05")],
      } as Backup["tables"],
    });
    const summary = await importBackup(parsed(text));
    expect((await db.measurements.get("local-m"))!.value).toBe(79);
    expect(await db.measurements.get("file-m")).toBeUndefined();
    expect(await db.measurements.get("file-m2")).toBeDefined();
    expect((await db.planned_days.get("local-d"))!.status).toBe("skipped");
    expect(await db.planned_days.get("file-d")).toBeUndefined();
    expect(await db.planned_days.get("file-d2")).toBeDefined();
    expect(summary.skipped.measurements).toBe(1);
    expect(summary.skipped.planned_days).toBe(1);
  });

  it("keeps existing settings and only fills in missing ones; ignores secrets in a file", async () => {
    await db.meta.put({ key: "settings", value: { unit: "kg" } });
    const text = serializeBackup({
      format: BACKUP_FORMAT,
      version: 1,
      exported_at: "2026-10-16T12:00:00.000Z",
      tables: {
        meta: [
          { key: "settings", value: { unit: "lb" } },
          { key: "goals", value: { goalType: "hypertrophy" } },
          { key: "lyfta_key", value: "planted" },
        ],
      } as Backup["tables"],
    });
    await importBackup(parsed(text));
    expect((await db.meta.get("settings"))!.value).toEqual({ unit: "kg" });
    expect((await db.meta.get("goals"))!.value).toEqual({ goalType: "hypertrophy" });
    expect(await db.meta.get("lyfta_key")).toBeUndefined();
  });

  it("drops child rows whose parent is not being added", async () => {
    const text = serializeBackup({
      format: BACKUP_FORMAT,
      version: 1,
      exported_at: "2026-10-16T12:00:00.000Z",
      tables: { workout_exercises: [we("orphan", "missing")], sets: [set("orphan-s", "orphan")] } as Backup["tables"],
    });
    const summary = await importBackup(parsed(text));
    expect(await db.workout_exercises.count()).toBe(0);
    expect(await db.sets.count()).toBe(0);
    expect(summary.skipped.workout_exercises).toBe(1);
  });
});

describe("validation happens before anything is written", () => {
  const base = (tables: Record<string, unknown>, o: Record<string, unknown> = {}) =>
    JSON.stringify({ format: BACKUP_FORMAT, version: 1, exported_at: "2026-10-16T12:00:00.000Z", tables, ...o });
  const error = (text: string) => {
    const r = parseBackup(text);
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.error;
  };

  it("rejects non-JSON, foreign files and newer versions", () => {
    expect(error("not json")).toMatch(/not valid JSON/);
    expect(error(JSON.stringify({ workouts: [] }))).toMatch(/not a Lift backup/);
    expect(error(base({}, { version: BACKUP_VERSION + 1 }))).toMatch(/newer version/);
    expect(error(base({}, { version: "1" }))).toMatch(/version/);
    expect(error(base({}, { tables: [] }))).toMatch(/no data tables/);
  });

  it("rejects a bad row anywhere in the file, naming the table, row and field", () => {
    const good = [workout("w1")];
    expect(error(base({ workouts: good, sets: [set("s1", "we1", { weight: "80" as unknown as number })] }))).toBe(
      'sets row 1: "weight" must be a number',
    );
    expect(error(base({ workouts: [workout("w1"), { ...workout("w2"), id: "" }] }))).toMatch(/workouts row 2: "id"/);
    expect(error(base({ routines: [routine("r1", { source: "spam" as RoutineRow["source"] })] }))).toMatch(/routines row 1: "source"/);
    expect(error(base({ sets: "nope" }))).toMatch(/"sets" must be a list/);
    expect(error(base({ workouts: [workout("w1"), workout("w1")] }))).toMatch(/same id/);
    expect(error(base({ planned_days: [day("a", "2026-10-03"), day("b", "2026-10-03")] }))).toMatch(/same date/);
    expect(error(base({ measurements: [measurement("a"), measurement("b")] }))).toMatch(/same type and date/);
    expect(error(base({ photos: [{ id: "p", taken_at: "x", pose: null, image: "data:text/html;base64,PGI+" }] }))).toMatch(/embedded image/);
    expect(error(base({ meta: [{ key: "settings" }] }))).toMatch(/no value/);
  });

  it("an invalid file leaves the database untouched", async () => {
    await seed();
    const before = await exportedText();
    const text = base({ workouts: [workout("new-1")], sets: [{ id: "bad" }] });
    expect(parseBackup(text).ok).toBe(false);
    expect(await db.workouts.get("new-1")).toBeUndefined();
    expect(await exportedText()).toBe(before);
  });

  it("accepts older rows with missing nullable fields, storing them as null, and strips unknown fields", () => {
    const legacy: Record<string, unknown> = { ...workout("w1"), extra: "x" };
    delete legacy.notes;
    delete legacy.routine_id;
    const b = parsed(base({ workouts: [legacy] }));
    expect(b.tables.workouts[0]).toEqual({ ...workout("w1"), notes: null, routine_id: null });
    expect(b.tables.sets).toEqual([]);
  });
});

describe("planned day reminder_time (own reminder time for one day)", () => {
  it("round-trips reminder_time through export, wipe and import", async () => {
    await db.planned_days.bulkPut([day("d1", "2026-10-14", { reminder_time: "06:00" }), day("d2", "2026-10-15")]);
    const before = await db.planned_days.toArray();
    const t = await exportedText();
    await clearAll();
    await importBackup(parsed(t));
    expect(await db.planned_days.toArray()).toEqual(before);
    expect((await db.planned_days.get("d1"))!.reminder_time).toBe("06:00");
    expect("reminder_time" in (await db.planned_days.get("d2"))!).toBe(false);
  });

  it("older backups without the field still import", () => {
    const text = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: "2026-10-16T12:00:00.000Z", tables: { planned_days: [day("d1", "2026-10-14")] } });
    const b = parsed(text);
    expect("reminder_time" in b.tables.planned_days[0]).toBe(false);
  });

  it("a wrong type is rejected, not imported", () => {
    const bad = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: "2026-10-16T12:00:00.000Z", tables: { planned_days: [{ ...day("d1", "2026-10-14"), reminder_time: 600 }] } });
    expect(parseBackup(bad).ok).toBe(false);
  });
});

describe("cardio sets (time and distance)", () => {
  it("round-trips duration_sec and distance_km, and strength sets stay without them", async () => {
    await db.workouts.put(workout("w1"));
    await db.workout_exercises.put(we("we1", "w1", { exercise_id: "Recumbent_Bike" }));
    await db.sets.bulkPut([
      set("c1", "we1", { reps: 0, weight: 0, rir: null, duration_sec: 1200, distance_km: 6.2 }),
      set("c2", "we1", { set_no: 2, reps: 0, weight: 0, rir: null, duration_sec: 600, distance_km: null }),
      set("s1", "we1", { set_no: 3 }),
    ]);
    const before = await db.sets.toArray();
    const t = await exportedText();
    await clearAll();
    await importBackup(parsed(t));
    expect(await db.sets.toArray()).toEqual(before);
    expect("duration_sec" in (await db.sets.get("s1"))!).toBe(false);
    const queued = (await db.outbox.toArray()).filter((o) => o.table === "sets").map((o) => o.row);
    expect(queued.find((r) => r.id === "c1")).toMatchObject({ duration_sec: 1200, distance_km: 6.2 });
  });

  it("rejects a negative or non-numeric time or distance", () => {
    const file = (o: Partial<SetRow> | Record<string, unknown>) =>
      JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: "2026-10-16T12:00:00.000Z", tables: { sets: [{ ...set("c1", "we1"), ...o }] } });
    expect(parseBackup(file({ duration_sec: -5 })).ok).toBe(false);
    expect(parseBackup(file({ distance_km: "6.2" })).ok).toBe(false);
    expect(parseBackup(file({ duration_sec: null, distance_km: 3 })).ok).toBe(true);
  });

  it("rejects a time that is not whole seconds within 0 to 23:59:59, and a distance over 1000 km", () => {
    const file = (o: Record<string, unknown>) =>
      JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: "2026-10-16T12:00:00.000Z", tables: { sets: [{ ...set("c1", "we1"), ...o }] } });
    expect(parseBackup(file({ duration_sec: 12.5 })).ok).toBe(false);
    expect(parseBackup(file({ duration_sec: 86_400 })).ok).toBe(false);
    expect(parseBackup(file({ duration_sec: 86_399 })).ok).toBe(true);
    expect(parseBackup(file({ duration_sec: 0 })).ok).toBe(true);
    expect(parseBackup(file({ distance_km: 1000.01 })).ok).toBe(false);
    expect(parseBackup(file({ distance_km: 1000 })).ok).toBe(true);
    expect(parseBackup(file({ distance_km: -0.1 })).ok).toBe(false);
    expect(parseBackup(file({ distance_km: "5" })).ok).toBe(false);
    const bad = parseBackup(file({ duration_sec: 90_000 }));
    expect(bad.ok === false && bad.error).toMatch(/sets row 1: "duration_sec" must be whole seconds/);
  });
});

describe("planned day was_marked (undo of a move keeps a marked date)", () => {
  const text = (planned_days: unknown[]) =>
    JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: "2026-10-16T12:00:00.000Z", tables: { planned_days } });

  it("round-trips was_marked through export, wipe and import", async () => {
    await db.planned_days.bulkPut([
      day("d1", "2026-10-03", { routine_id: "r1", moved_from: "2026-10-02", was_marked: true }),
      day("d2", "2026-10-04"),
    ]);
    const before = await db.planned_days.toArray();
    const t = await exportedText();
    expect(BACKUP_VERSION).toBe(parsed(t).version);
    await clearAll();
    await importBackup(parsed(t));
    expect(await db.planned_days.toArray()).toEqual(before);
    expect((await db.planned_days.get("d1"))!.was_marked).toBe(true);
    expect("was_marked" in (await db.planned_days.get("d2"))!).toBe(false);
  });

  it("imports older files without the field and leaves it out (not null)", () => {
    const b = parsed(text([day("d1", "2026-10-03")]));
    expect(b.tables.planned_days[0]).toEqual(day("d1", "2026-10-03"));
    expect("was_marked" in b.tables.planned_days[0]).toBe(false);
  });

  it("keeps false, and rejects a non-boolean was_marked", () => {
    expect(parsed(text([day("d1", "2026-10-03", { was_marked: false })])).tables.planned_days[0].was_marked).toBe(false);
    const r = parseBackup(text([{ ...day("d1", "2026-10-03"), was_marked: "yes" }]));
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).toMatch(/was_marked/);
  });
});

describe("routine split-day links", () => {
  const SPLIT = { name: "PPL", days: [{ id: "day-push", name: "Push", muscles: ["Chest"] }, { id: "day-pull", name: "Pull", muscles: ["Back"] }] };

  it("round-trips split_day_id and the split's day ids, and queues the link for sync", async () => {
    await db.routines.bulkPut([
      routine("r1", { split_day_id: "day-push" }),
      routine("r2", { name: "Pull", split_day_id: null }),
      routine("r3", { name: "Old" }),
    ]);
    await db.meta.put({ key: "split", value: SPLIT });
    const before = await db.routines.toArray();
    const text = await exportedText();
    expect(text).toContain('"split_day_id":"day-push"');
    await clearAll();

    await importBackup(parsed(text));
    expect(await db.routines.toArray()).toEqual(before);
    expect((await db.routines.get("r1"))!.split_day_id).toBe("day-push");
    expect((await db.routines.get("r2"))!.split_day_id).toBeNull();
    expect("split_day_id" in (await db.routines.get("r3"))!).toBe(false);
    expect((await db.meta.get("split"))!.value).toEqual(SPLIT);

    const out = (await db.outbox.toArray()).filter((o) => o.table === "routines");
    expect(out.find((o) => o.row.id === "r1")!.row.split_day_id).toBe("day-push");
    expect(out.find((o) => o.row.id === "r2")!.row.split_day_id).toBeNull();
  });

  it("rejects a split_day_id that is not text or null", () => {
    const text = JSON.stringify({
      format: BACKUP_FORMAT,
      version: 1,
      exported_at: "2026-10-16T12:00:00.000Z",
      tables: { routines: [{ ...routine("r1"), split_day_id: 5 }] },
    });
    const r = parseBackup(text);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).toMatch(/routines row 1: "split_day_id"/);
  });

  it("leaves split_day_id out of older routine rows that never had it", () => {
    const text = JSON.stringify({ format: BACKUP_FORMAT, version: 1, exported_at: "x", tables: { routines: [routine("r1")] } });
    const b = parsed(text);
    expect(b.tables.routines[0]).toEqual(routine("r1"));
    expect("split_day_id" in b.tables.routines[0]).toBe(false);
  });
});

describe("exercise renames (own table since db version 6)", () => {
  const file = (tables: Record<string, unknown>, exported_at = "2026-10-16T12:00:00.000Z") =>
    JSON.stringify({ format: BACKUP_FORMAT, version: 1, exported_at, tables });
  const rn = (exercise_id: string, name: string | null, updated_at = "2026-10-10T08:00:00.000Z") => ({ exercise_id, name, updated_at });

  it("exports named rows with their change time, leaves out resets, and counts them as one settings entry", async () => {
    await seed();
    await db.exercise_renames.bulkPut([rn("squat", "Back Squat"), rn("custom-1", "My Fly"), rn("bench", null)]);
    const b = parsed(await exportedText());
    expect(b.tables.exercise_renames.map((r) => r.exercise_id).sort()).toEqual(["custom-1", "squat"]);
    expect(b.tables.exercise_renames.find((r) => r.exercise_id === "squat")).toEqual(rn("squat", "Back Squat"));
    expect(b.tables.meta.map((m) => m.key)).not.toContain("renames");
    expect(backupCounts(b).meta).toBe(3);
  });

  it("round-trips after a wipe and queues each name for sync with its original change time", async () => {
    await db.exercise_renames.bulkPut([rn("squat", "Back Squat"), rn("custom-1", "My Fly")]);
    const text = await exportedText();
    await clearAll();
    const summary = await importBackup(parsed(text));
    expect(await db.exercise_renames.get("squat")).toEqual(rn("squat", "Back Squat"));
    expect((await db.exercise_renames.get("custom-1"))?.name).toBe("My Fly");
    expect(summary.added.meta).toBe(1);
    expect(summary.skipped.meta).toBe(0);
    const out = (await db.outbox.toArray()).filter((o) => o.table === "exercise_renames");
    expect(out.map((o) => o.row).sort((a, b) => String(a.exercise_id).localeCompare(String(b.exercise_id)))).toEqual([
      rn("custom-1", "My Fly"),
      rn("squat", "Back Squat"),
    ]);
    expect(await db.meta.get("renames")).toBeUndefined();
  });

  it("an older file's next_targets meta entry is not restored and not counted: targets now live in their own synced table", async () => {
    const f = parsed(file({ meta: [{ key: "next_targets", value: { squat: { sets: 3, reps: 8, weight: 55, reason: "r", set_at: "2026-12-22T10:00:00.000Z" } } }, { key: "goals", value: {} }] }));
    expect(backupCounts(f).meta).toBe(1);
    await importBackup(f);
    expect(await db.meta.get("next_targets")).toBeUndefined();
    expect(await db.meta.get("goals")).toBeDefined();
    await db.meta.put({ key: "next_targets", value: {} });
    expect((await exportBackup()).tables.meta.map((m) => m.key)).not.toContain("next_targets");
  });

  it("a renames-only file is not empty on the restore screen", () => {
    expect(backupCounts(parsed(file({ exercise_renames: [rn("squat", "A")] }))).meta).toBe(1);
    expect(backupCounts(parsed(file({ meta: [{ key: "renames", value: { squat: "A" } }] }))).meta).toBe(1);
  });

  it("merges exercise by exercise: a name or reset already on this device wins", async () => {
    await db.exercise_renames.bulkPut([rn("squat", "Local Squat"), rn("bench", null)]);
    const summary = await importBackup(parsed(file({ exercise_renames: [rn("squat", "File Squat"), rn("bench", "File Bench"), rn("row", "File Row")] })));
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Local Squat");
    expect((await db.exercise_renames.get("bench"))?.name).toBeNull();
    expect((await db.exercise_renames.get("row"))?.name).toBe("File Row");
    expect(summary.added.meta).toBe(1);
    expect((await db.outbox.toArray()).map((o) => o.row.exercise_id)).toEqual(["row"]);
  });

  it("restores an older file that keeps renames in meta, without writing the old meta key", async () => {
    const summary = await importBackup(
      parsed(file({ meta: [{ key: "renames", value: { squat: "Back Squat", "custom-1": "My Fly", junk: 5 } }, { key: "goals", value: {} }] }, "2026-09-01T00:00:00.000Z")),
    );
    expect(await db.exercise_renames.get("squat")).toEqual(rn("squat", "Back Squat", "2026-09-01T00:00:00.000Z"));
    expect((await db.exercise_renames.get("custom-1"))?.name).toBe("My Fly");
    expect(await db.exercise_renames.get("junk")).toBeUndefined();
    expect(await db.meta.get("renames")).toBeUndefined();
    expect((await db.meta.get("goals"))?.value).toEqual({});
    expect(summary.added.meta).toBe(2);
    expect((await db.outbox.toArray()).filter((o) => o.table === "exercise_renames")).toHaveLength(2);
  });

  it("an older file's meta map also loses to names already here", async () => {
    await db.exercise_renames.put(rn("squat", "Local Squat"));
    const summary = await importBackup(parsed(file({ meta: [{ key: "renames", value: { squat: "Old Squat" } }] })));
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Local Squat");
    expect(summary.added.meta).toBe(0);
    expect(summary.skipped.meta).toBe(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it("the table wins over the meta map for the same exercise in one file", async () => {
    await importBackup(parsed(file({ exercise_renames: [rn("squat", "Table")], meta: [{ key: "renames", value: { squat: "Meta", bench: "Meta Bench" } }] })));
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Table");
    expect((await db.exercise_renames.get("bench"))?.name).toBe("Meta Bench");
  });

  it("is idempotent", async () => {
    const text = file({ exercise_renames: [rn("squat", "A")] });
    await importBackup(parsed(text));
    const again = await importBackup(parsed(text));
    expect(again.added.meta).toBe(0);
    expect(again.skipped.meta).toBe(1);
    expect(await db.outbox.count()).toBe(1);
  });

  it("rejects bad rename rows before anything is written", () => {
    const bad = (rows: unknown) => {
      const r = parseBackup(file({ exercise_renames: rows }));
      return r.ok ? "" : r.error;
    };
    expect(bad("nope")).toMatch(/"exercise_renames" must be a list/);
    expect(bad([{ exercise_id: "", name: "A", updated_at: "2026-10-10T08:00:00.000Z" }])).toMatch(/exercise_renames row 1: "exercise_id"/);
    expect(bad([{ exercise_id: "squat", name: null, updated_at: "2026-10-10T08:00:00.000Z" }])).toMatch(/"name"/);
    expect(bad([{ exercise_id: "squat", name: "A", updated_at: "soon" }])).toMatch(/"updated_at" is not a date/);
    expect(bad([rn("squat", "A"), rn("squat", "B")])).toMatch(/same exercise_id/);
  });

  it("older files without the table still parse", () => {
    expect(parsed(file({})).tables.exercise_renames).toEqual([]);
  });
});

describe("exercise pictures (own table since db version 7)", () => {
  const file = (tables: Record<string, unknown>) => JSON.stringify({ format: BACKUP_FORMAT, version: 1, exported_at: "2026-10-16T12:00:00.000Z", tables });
  const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  const TIKTOK = "https://www.tiktok.com/@coach/video/123";
  const COVER = "https://p16.tiktokcdn.com/cover.jpg";
  const md = (exercise_id: string, fields: Record<string, string | null> = {}, updated_at = "2026-10-10T08:00:00.000Z") => ({
    exercise_id,
    photo: null,
    thumbnail_url: null,
    video_url: null,
    ...fields,
    updated_at,
  });

  it("exports pictures and links with their change time, leaving out removals", async () => {
    await db.exercise_media.bulkPut([md("squat", { photo: PHOTO }), md("custom-1", { thumbnail_url: COVER, video_url: TIKTOK }), md("bench")]);
    const b = parsed(await exportedText());
    expect(b.tables.exercise_media.map((r) => r.exercise_id).sort()).toEqual(["custom-1", "squat"]);
    expect(b.tables.exercise_media.find((r) => r.exercise_id === "squat")).toEqual(md("squat", { photo: PHOTO }));
    expect(backupCounts(b).exercise_media).toBe(2);
  });

  it("round-trips after a wipe and queues each one for sync with its original change time", async () => {
    await db.exercise_media.bulkPut([md("squat", { photo: PHOTO, video_url: TIKTOK })]);
    const text = await exportedText();
    await clearAll();
    const summary = await importBackup(parsed(text));
    expect(await db.exercise_media.get("squat")).toEqual(md("squat", { photo: PHOTO, video_url: TIKTOK }));
    expect(summary.added.exercise_media).toBe(1);
    const out = (await db.outbox.toArray()).filter((o) => o.table === "exercise_media");
    expect(out.map((o) => o.row)).toEqual([md("squat", { photo: PHOTO, video_url: TIKTOK })]);
  });

  it("a picture or removal already on this device wins; importing twice adds nothing", async () => {
    await db.exercise_media.bulkPut([md("squat", { photo: PHOTO }), md("bench")]);
    const text = file({ exercise_media: [md("squat", { video_url: TIKTOK }), md("bench", { photo: PHOTO }), md("row", { photo: PHOTO })] });
    const summary = await importBackup(parsed(text));
    expect((await db.exercise_media.get("squat"))?.video_url).toBeNull();
    expect((await db.exercise_media.get("bench"))?.photo).toBeNull();
    expect((await db.exercise_media.get("row"))?.photo).toBe(PHOTO);
    expect(summary.added.exercise_media).toBe(1);
    expect(summary.skipped.exercise_media).toBe(2);
    const again = await importBackup(parsed(text));
    expect(again.added.exercise_media).toBe(0);
    expect((await db.outbox.toArray()).map((o) => o.row.exercise_id)).toEqual(["row"]);
  });

  it("rejects unsafe or bad rows before anything is written", async () => {
    const bad = (rows: unknown) => {
      const r = parseBackup(file({ exercise_media: rows }));
      return r.ok ? "" : r.error;
    };
    expect(bad("nope")).toMatch(/"exercise_media" must be a list/);
    expect(bad([md("squat", { photo: "data:text/html;base64,PHNjcmlwdD4=" })])).toMatch(/exercise_media row 1: "photo" is not a small embedded image/);
    expect(bad([md("squat", { thumbnail_url: "http://x.test/a.jpg" })])).toMatch(/"thumbnail_url" is not a safe picture link/);
    expect(bad([md("squat", { video_url: "javascript:alert(1)" })])).toMatch(/"video_url" is not a web link/);
    expect(bad([md("squat", { photo: PHOTO }, "soon")])).toMatch(/"updated_at" is not a date/);
    expect(bad([md("squat", { photo: PHOTO }), md("squat", { photo: PHOTO })])).toMatch(/same exercise_id/);
    expect(await db.exercise_media.count()).toBe(0);
  });

  it("older files without the table still parse and restore", async () => {
    const b = parsed(file({}));
    expect(b.tables.exercise_media).toEqual([]);
    expect((await importBackup(b)).added.exercise_media).toBe(0);
  });
});

describe("Catch up weeks (own table since db version 8)", () => {
  const file = (tables: Record<string, unknown>) => JSON.stringify({ format: BACKUP_FORMAT, version: 1, exported_at: "2026-10-16T12:00:00.000Z", tables });
  const data = (pick: string) => ({ plan: null, swaps: { "2026-10-16|curl": pick }, added: { "2026-10-16": { routine_id: "r2", sets: 3, base_id: "r1", base_sig: "[]", extra: [{ exercise_id: "fly", target_sets: 3, target_reps: "10" }] } }, done: ["k"] });
  const wk = (week: string, pick = "hammer", updated_at = "2026-10-14T08:00:00.000Z") => ({ week, data: data(pick), updated_at });

  it("round-trips after a wipe and queues each week for sync with its change time", async () => {
    await db.catch_up_weeks.bulkPut([wk("2026-10-12"), wk("2026-10-05", "preacher")]);
    const text = await exportedText();
    expect(backupCounts(parsed(text)).catch_up_weeks).toBe(2);
    await clearAll();
    const summary = await importBackup(parsed(text));
    expect(await db.catch_up_weeks.get("2026-10-12")).toEqual(wk("2026-10-12"));
    expect(summary.added.catch_up_weeks).toBe(2);
    const out = (await db.outbox.toArray()).filter((o) => o.table === "catch_up_weeks");
    expect(out.map((o) => o.row.week).sort()).toEqual(["2026-10-05", "2026-10-12"]);
  });

  it("a week already on this device wins; importing twice adds nothing", async () => {
    await db.catch_up_weeks.put(wk("2026-10-12", "mine"));
    const text = file({ catch_up_weeks: [wk("2026-10-12", "theirs"), wk("2026-10-19")] });
    const summary = await importBackup(parsed(text));
    expect((await db.catch_up_weeks.get("2026-10-12"))?.data.swaps).toEqual({ "2026-10-16|curl": "mine" });
    expect(summary.added.catch_up_weeks).toBe(1);
    expect(summary.skipped.catch_up_weeks).toBe(1);
    expect((await importBackup(parsed(text))).added.catch_up_weeks).toBe(0);
  });

  it("cleans the plan inside and rejects rows with no week or change time before anything is written", async () => {
    const b = parsed(file({ catch_up_weeks: [{ ...wk("2026-10-12"), data: { ...data("x"), swaps: { a: 5 }, junk: 1 } }] }));
    expect(b.tables.catch_up_weeks[0].data).toEqual({ ...data("x"), swaps: {} });
    const bad = (rows: unknown) => {
      const r = parseBackup(file({ catch_up_weeks: rows }));
      return r.ok ? "" : r.error;
    };
    expect(bad("nope")).toMatch(/"catch_up_weeks" must be a list/);
    expect(bad([{ ...wk("2026-10-12"), week: "soon" }])).toMatch(/catch_up_weeks row 1 has no valid week/);
    expect(bad([wk("2026-10-12", "a", "never")])).toMatch(/catch_up_weeks row 1 has no valid week or change time/);
    expect(bad([wk("2026-10-12"), wk("2026-10-12")])).toMatch(/same week/);
    expect(bad([{ ...wk("2026-10-12"), data: { ...data("x"), added: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`2026-0${1 + (i % 9)}-${String(1 + (i % 28)).padStart(2, "0")}`, { routine_id: "r".repeat(190) + i, sets: 1 }])) } }])).toMatch(/catch_up_weeks row 1 is too big/);
    expect(await db.catch_up_weeks.count()).toBe(0);
  });

  it("older files without the table still parse and restore", async () => {
    const b = parsed(file({}));
    expect(b.tables.catch_up_weeks).toEqual([]);
    expect((await importBackup(b)).added.catch_up_weeks).toBe(0);
  });
});

describe("food log", () => {
  const file = (tables: Record<string, unknown>) => JSON.stringify({ format: BACKUP_FORMAT, version: 1, exported_at: "2026-12-24T12:00:00.000Z", tables });
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const AT = "2026-12-24T02:00:00.000Z";
  const tofu = { food_id: "afcd:F1", name: "Tofu", grams: 200, unit: "g", amount: 200, rough: false, per100: { kcal: 120, iron: 2.66 } };
  const meal = (n: number, o: Record<string, unknown> = {}) => ({
    id: id(n), date: "2026-12-24", eaten_at: AT, name: "Lunch", serves: 1, source: "search", photo_path: null, ingredients: [tofu], updated_at: AT, deleted_at: null, ...o,
  });
  const food = (n: number, o: Record<string, unknown> = {}) => ({ id: id(n), kind: "dish", name: "Dal", serves: 4, ingredients: [tofu], per100: null, units: null, updated_at: AT, deleted_at: null, ...o });
  const settings = { id: "food", activity: "light", kcal_goal: 2400, protein_goal: null, tracked: ["iron"], supplements: [{ id: id(9), name: "Iron", on: false, nutrients: { iron: 24 } }], supplement_log: [{ id: id(9), name: "Iron", nutrients: { iron: 24 }, from: "2026-12-01", until: "2026-12-20" }], diet: "vegan", never_suggest: ["liver"], updated_at: AT };

  it("round-trips after a wipe, without deleted rows, and queues each row with its change time", async () => {
    await db.meals.bulkPut([meal(1), meal(2, { deleted_at: AT })] as never[]);
    await db.foods.bulkPut([food(3), food(4, { deleted_at: AT })] as never[]);
    await db.food_settings.put(settings as never);
    await db.meta.put({ key: "food:settings_loaded", value: true });
    const text = await exportedText();
    expect(backupCounts(parsed(text))).toMatchObject({ meals: 1, foods: 1, food_settings: 1 });
    await clearAll();
    const summary = await importBackup(parsed(text));
    expect(summary.added).toMatchObject({ meals: 1, foods: 1, food_settings: 1 });
    expect(await db.meals.toArray()).toEqual([meal(1)]);
    expect(await db.foods.toArray()).toEqual([food(3)]);
    expect(await db.food_settings.toArray()).toEqual([settings]);
    // A restored device has still not heard from the server.
    expect(await db.meta.get("food:settings_loaded")).toBeUndefined();
    expect((await db.outbox.toArray()).map((o) => [o.table, o.row.updated_at])).toEqual([["meals", AT], ["foods", AT], ["food_settings", AT]]);
    expect((await importBackup(parsed(text))).added).toMatchObject({ meals: 0, foods: 0, food_settings: 0 });
  });

  it("round-trips meal photos, to be uploaded again, and never brings back a deleted meal's", async () => {
    const pic = () => new Blob([PNG], { type: "image/png" });
    await db.meals.bulkPut([meal(1, { photo_path: "someone/old.jpg" }), meal(2)] as never[]);
    await db.meal_photos.bulkPut([{ id: id(1), blob: pic() }, { id: id(2), blob: pic() }]);
    const text = await exportedText();
    await clearAll();
    await db.meals.put(meal(2, { deleted_at: AT }) as never);
    const { added, skipped } = await importBackup(parsed(text));
    expect([added.meal_photos, skipped.meal_photos]).toEqual([1, 1]);
    expect((await db.meals.get(id(1)))?.photo_path).toBeNull();
    const photo = (await db.meal_photos.get(id(1)))!;
    expect(new Uint8Array(await photo.blob.arrayBuffer())).toEqual(new Uint8Array(PNG));
    expect(await db.meal_photos.count()).toBe(1);
    const bad = parseBackup(file({ meal_photos: [{ id: id(1), image: "data:text/html;base64,PGI+" }] }));
    expect(bad.ok ? "" : bad.error).toMatch(/meal_photos row 1.*embedded image/);
  });

  it("what is on this device wins: a changed meal, a deleted one and the settings stay", async () => {
    await db.meals.bulkPut([meal(1, { name: "Mine" }), meal(2, { deleted_at: AT })] as never[]);
    await db.food_settings.put({ ...settings, diet: "anything" } as never);
    const summary = await importBackup(parsed(file({ meals: [meal(1), meal(2), meal(3, { deleted_at: AT })], food_settings: [settings] })));
    expect(summary.added).toMatchObject({ meals: 0, food_settings: 0 });
    expect(summary.skipped).toMatchObject({ meals: 3, food_settings: 1 });
    expect((await db.meals.get(id(1)))?.name).toBe("Mine");
    expect((await db.meals.get(id(2)))?.deleted_at).toBe(AT);
    expect(await db.meals.get(id(3))).toBeUndefined();
    expect((await db.food_settings.get("food"))?.diet).toBe("anything");
    expect(await db.outbox.count()).toBe(0);
  });

  it("rejects bad rows before anything is written, and keeps a missing nutrient missing", () => {
    const bad = (tables: Record<string, unknown>) => {
      const r = parseBackup(file(tables));
      return r.ok ? "" : r.error;
    };
    expect(bad({ meals: "x" })).toMatch(/"meals" must be a list/);
    expect(bad({ meals: [meal(1), meal(2, { ingredients: [{ ...tofu, grams: -1 }] })] })).toMatch(/meals row 2 is not valid/);
    expect(bad({ meals: [null] })).toMatch(/meals row 1 is not valid/);
    expect(bad({ meals: [meal(1), meal(1)] })).toMatch(/same id/);
    expect(bad({ foods: [food(1, { per100: {} })] })).toMatch(/foods row 1 is not valid/);
    expect(bad({ food_settings: [settings, settings] })).toMatch(/same id/);
    const b = parsed(file({ meals: [meal(1, { ingredients: [{ ...tofu, per100: { kcal: 120, iron: null } }] })] }));
    expect(b.tables.meals[0].ingredients[0].per100).toEqual({ kcal: 120 });
  });

  it("older files without food data still parse and restore", async () => {
    const b = parsed(file({}));
    expect([b.tables.meals, b.tables.foods, b.tables.food_settings]).toEqual([[], [], []]);
    expect((await importBackup(b)).added).toMatchObject({ meals: 0, foods: 0, food_settings: 0 });
  });
});
