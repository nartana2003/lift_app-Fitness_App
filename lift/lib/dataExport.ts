"use client";

// Export every piece of local data to one JSON file, and restore from it.
// Import is additive: it validates the whole file first, then only adds rows
// this device does not already have. It never deletes or overwrites local data.
import {
  db,
  LEGACY_NEXT_TARGETS_KEY,
  LEGACY_RENAMES_KEY,
  type CatchUpWeekRow,
  type CustomExerciseRow,
  type ExerciseMediaRow,
  type ExerciseRenameRow,
  type FoodSettingsRow,
  type MealRow,
  type MeasurementRow,
  type PlannedDayRow,
  type RoutineExerciseRow,
  type RoutineRow,
  type SetRow,
  type SyncTable,
  type UserFoodRow,
  type WorkoutExerciseRow,
  type WorkoutRow,
} from "./offline/db";
import { catchUpWeekFromRemote, weekTooBig, cleanMediaPhoto, cleanMediaThumbnail, cleanMediaVideo, foodSettingsFromRemote, hasMedia, legacyRenames, mealFromRemote, userFoodFromRemote } from "./offline/remote";
import { enqueue, FOOD_SETTINGS_LOADED_KEY, WORKOUT_SENDS_KEY } from "./offline/sync";
import { MAX_DISTANCE_KM, MAX_DURATION_SEC } from "./cardio";

export const BACKUP_FORMAT = "lift-backup";
export const BACKUP_VERSION = 1;

/**
 * meta keys never written to (or restored from) a backup: the Lyfta API key is a
 * secret, and lastPull, the upload count and the food settings mark are per-device sync state.
 */
export const EXCLUDED_META_KEYS: readonly string[] = ["lyfta_key", "lastPull", FOOD_SETTINGS_LOADED_KEY, WORKOUT_SENDS_KEY];

/**
 * A photo with its image inlined as a base64 data URL, so it fits in JSON.
 * `workout_id` is the workout a Finish-screen photo belongs to; left out for
 * photos with no workout (and in backups made before it was exported).
 */
export type ExportedPhoto = {
  id: string;
  taken_at: string;
  pose: "front" | "side" | "back" | null;
  image: string;
  workout_id?: string;
};

/** The photo's workout link (an extra, unindexed field on the photos row), or undefined. */
const photoWorkoutId = (p: object): string | undefined => {
  const w = (p as { workout_id?: unknown }).workout_id;
  return typeof w === "string" && w.length > 0 ? w : undefined;
};
/** A meal's photo, by the meal's id. */
export type ExportedMealPhoto = { id: string; image: string };
export type MetaEntry = { key: string; value: unknown };

export type BackupTables = {
  workouts: WorkoutRow[];
  workout_exercises: WorkoutExerciseRow[];
  sets: SetRow[];
  measurements: MeasurementRow[];
  photos: ExportedPhoto[];
  custom_exercises: CustomExerciseRow[];
  routines: RoutineRow[];
  routine_exercises: RoutineExerciseRow[];
  planned_days: PlannedDayRow[];
  meta: MetaEntry[];
  /** The user's own exercise pictures and video links (no removals). Left out of older files. */
  exercise_media: ExerciseMediaRow[];
  /**
   * The user's exercise names (named rows only, no resets). Left out of older
   * files, which keep them as the meta entry "renames" (id -> name) instead.
   */
  exercise_renames: ExerciseRenameRow[];
  /** Each week's Catch up plan (lib/catchUpWeek.ts). Left out of older files. */
  catch_up_weeks: CatchUpWeekRow[];
  /** The food log (lib/food/log.ts): meals, the user's own foods (no deleted ones) and the food settings. Left out of older files. */
  meals: MealRow[];
  foods: UserFoodRow[];
  food_settings: FoodSettingsRow[];
  /** Photos of those meals that are on this device. Left out of older files. */
  meal_photos: ExportedMealPhoto[];
};
/**
 * The tables counted on the restore screen. Renames are counted under meta
 * ("Settings and goals") as one entry, as when they were a meta entry.
 */
export type BackupTable = Exclude<keyof BackupTables, "exercise_renames">;

export type Backup = { format: typeof BACKUP_FORMAT; version: number; exported_at: string; tables: BackupTables };

/** Parents come before children. */
export const BACKUP_TABLES: BackupTable[] = [
  "workouts",
  "workout_exercises",
  "sets",
  "measurements",
  "photos",
  "custom_exercises",
  "routines",
  "routine_exercises",
  "planned_days",
  "exercise_media",
  "catch_up_weeks",
  "meals",
  "foods",
  "food_settings",
  "meal_photos",
  "meta",
];

export const TABLE_LABELS: Record<BackupTable, string> = {
  workouts: "Workouts",
  workout_exercises: "Workout exercises",
  sets: "Sets",
  measurements: "Measurements",
  photos: "Progress photos",
  custom_exercises: "Custom exercises",
  routines: "Routines",
  routine_exercises: "Routine exercises",
  planned_days: "Planned days",
  exercise_media: "Exercise pictures",
  catch_up_weeks: "Catch up plans",
  meals: "Meals",
  foods: "My foods",
  food_settings: "Food settings",
  meal_photos: "Meal photos",
  meta: "Settings and goals",
};

// ---------- Export ----------

const DATA_URL = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]*={0,2})$/;

/** Base64 data URL for a Blob. Works in the browser and in Node (no FileReader needed). */
export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || "image/jpeg"};base64,${btoa(bin)}`;
}

export function dataUrlToBlob(url: string): Blob {
  const m = DATA_URL.exec(url);
  if (!m) throw new Error("Not an image data URL");
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}

/** Snapshot of all local data. Leaves out the sync outbox, the in-progress workout and secrets. */
export async function exportBackup(now: Date = new Date()): Promise<Backup> {
  const photos = await db.photos.toArray();
  const meals = (await db.meals.toArray()).filter((r) => !r.deleted_at);
  const mealPhotos = (await db.meal_photos.bulkGet(meals.map((m) => m.id))).filter((p) => p !== undefined);
  const meta = (await db.meta.toArray()).filter((m) => !EXCLUDED_META_KEYS.includes(m.key) && m.key !== LEGACY_RENAMES_KEY && m.key !== LEGACY_NEXT_TARGETS_KEY);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: now.toISOString(),
    tables: {
      workouts: await db.workouts.toArray(),
      workout_exercises: await db.workout_exercises.toArray(),
      sets: await db.sets.toArray(),
      measurements: await db.measurements.toArray(),
      photos: await Promise.all(
        photos.map(async (p) => {
          const out: ExportedPhoto = { id: p.id, taken_at: p.taken_at, pose: p.pose ?? null, image: await blobToDataUrl(p.blob) };
          const workoutId = photoWorkoutId(p);
          if (workoutId) out.workout_id = workoutId;
          return out;
        }),
      ),
      custom_exercises: await db.custom_exercises.toArray(),
      routines: await db.routines.toArray(),
      routine_exercises: await db.routine_exercises.toArray(),
      planned_days: await db.planned_days.toArray(),
      meta,
      exercise_media: (await db.exercise_media.toArray()).filter((r) => hasMedia(r)),
      exercise_renames: (await db.exercise_renames.toArray()).filter((r) => !!r.name),
      catch_up_weeks: await db.catch_up_weeks.toArray(),
      meals,
      foods: (await db.foods.toArray()).filter((r) => !r.deleted_at),
      food_settings: await db.food_settings.toArray(),
      meal_photos: await Promise.all(mealPhotos.map(async (p) => ({ id: p.id, image: await blobToDataUrl(p.blob) }))),
    },
  };
}

export const backupFilename = (now: Date = new Date()) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `lift-backup-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.json`;
};

export const serializeBackup = (b: Backup) => JSON.stringify(b);

// ---------- Validation ----------

/**
 * Field kinds. A trailing "?" means nullable: null or a missing field (older rows)
 * is accepted and stored as null. "optstring" and "optboolean" may be left out
 * entirely (then the field is omitted, not stored as null).
 * "optstring?" may be left out entirely (it stays left out) or be text or null.
 */
type Kind =
  | "string"
  | "string?"
  | "number"
  | "number?"
  | "boolean"
  | "string[]"
  | "true"
  | "optstring"
  | "optboolean"
  | "optstring?"
  | "duration?"
  | "distance?"
  | { oneOf: readonly string[]; nullable?: boolean };

type Schema = Record<string, Kind>;

type RowTable = Exclude<BackupTable, "meta" | "photos" | "exercise_media" | "catch_up_weeks" | "meals" | "foods" | "food_settings" | "meal_photos">;

const SCHEMAS: Record<RowTable, Schema> = {
  workouts: { id: "string", started_at: "string", ended_at: "string?", notes: "string?", routine_id: "string?" },
  workout_exercises: { id: "string", workout_id: "string", exercise_id: "string", position: "number" },
  sets: {
    id: "string",
    workout_exercise_id: "string",
    set_no: "number",
    reps: "number",
    weight: "number",
    is_warmup: "boolean",
    rir: "number?",
    completed_at: "string",
    // Cardio time and distance (left out on strength sets and in older backups).
    duration_sec: "duration?",
    distance_km: "distance?",
  },
  measurements: { id: "string", type: "string", value: "number", date: "string" },
  custom_exercises: {
    id: "string",
    name: "string",
    muscle_groups: "string[]",
    secondary_groups: "string[]",
    equipment: "string",
    category: "string",
    mechanic: "string?",
    force: "string?",
    level: "string",
    instructions: "string[]",
    image_urls: "string[]",
    tiktok_url: "string",
    video_url: "optstring",
    custom: "true",
  },
  routines: {
    id: "string",
    name: "string",
    day_label: "string?",
    source: { oneOf: ["manual", "ai", "social"] },
    kind: { oneOf: ["routine", "mini"] },
    source_url: "string?",
    platform: { oneOf: ["tiktok", "instagram", "youtube"], nullable: true },
    thumbnail_url: "string?",
    creator: "string?",
    notes: "string?",
    created_at: "string",
    // The split day the routine belongs to (left out on older rows and unlinked routines).
    split_day_id: "optstring?",
  },
  routine_exercises: {
    id: "string",
    routine_id: "string",
    exercise_id: "string",
    position: "number",
    target_sets: "number",
    target_reps: "string",
  },
  planned_days: {
    id: "string",
    date: "string",
    routine_id: "string?",
    status: { oneOf: ["planned", "done", "skipped", "moved"] },
    workout_id: "string?",
    skip_reason: { oneOf: ["busy", "tired", "sore", "sick", "injury", "travel", "rest", "other"], nullable: true },
    skip_note: "string?",
    moved_to: "string?",
    moved_from: "string?",
    created_at: "string",
    was_marked: "optboolean",
    reminder_time: "optstring?",
  },
};

const PHOTO_SCHEMA: Schema = {
  id: "string",
  taken_at: "string",
  pose: { oneOf: ["front", "side", "back"], nullable: true },
  image: "string",
  // The workout a photo was taken for (left out in older backups and for unlinked photos).
  workout_id: "optstring?",
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

type Check = { ok: true; value: unknown } | { ok: false; why: string };

/** Check one field; returns the normalised value or why it is wrong. */
function checkField(v: unknown, kind: Kind): Check {
  const ok = (value: unknown): Check => ({ ok: true, value });
  const bad = (why: string): Check => ({ ok: false, why });
  if (typeof kind === "object") {
    if ((v === null || v === undefined) && kind.nullable) return ok(null);
    return typeof v === "string" && kind.oneOf.includes(v) ? ok(v) : bad(`must be one of ${kind.oneOf.join(", ")}`);
  }
  switch (kind) {
    case "string":
      return typeof v === "string" && v.length > 0 ? ok(v) : bad("must be non-empty text");
    case "string?":
      if (v === null || v === undefined) return ok(null);
      return typeof v === "string" ? ok(v) : bad("must be text or null");
    case "optstring":
      if (v === undefined) return ok(undefined);
      return typeof v === "string" ? ok(v) : bad("must be text");
    case "optboolean":
      if (v === undefined) return ok(undefined);
      return typeof v === "boolean" ? ok(v) : bad("must be true or false");
    case "optstring?":
      if (v === undefined) return ok(undefined);
      if (v === null) return ok(null);
      return typeof v === "string" ? ok(v) : bad("must be text or null");
    case "duration?":
      if (v === undefined) return ok(undefined);
      if (v === null) return ok(null);
      return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_DURATION_SEC
        ? ok(v)
        : bad(`must be whole seconds from 0 to ${MAX_DURATION_SEC}, or null`);
    case "distance?":
      if (v === undefined) return ok(undefined);
      if (v === null) return ok(null);
      return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_DISTANCE_KM
        ? ok(v)
        : bad(`must be km from 0 to ${MAX_DISTANCE_KM}, or null`);
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? ok(v) : bad("must be a number");
    case "number?":
      if (v === null || v === undefined) return ok(null);
      return typeof v === "number" && Number.isFinite(v) ? ok(v) : bad("must be a number or null");
    case "boolean":
      return typeof v === "boolean" ? ok(v) : bad("must be true or false");
    case "true":
      return v === true ? ok(true) : bad("must be true");
    case "string[]":
      return Array.isArray(v) && v.every((x) => typeof x === "string") ? ok([...v]) : bad("must be a list of text");
  }
}

const RENAME_SCHEMA: Schema = { exercise_id: "string", name: "string", updated_at: "string" };
const MEDIA_SCHEMA: Schema = { exercise_id: "string", photo: "string?", thumbnail_url: "string?", video_url: "string?", updated_at: "string" };

/** Each picture field must be safe (the same checks as sync), so a file can never bring in a script link or a huge image. */
const MEDIA_CHECKS: [field: "photo" | "thumbnail_url" | "video_url", ok: (v: unknown) => string | null, why: string][] = [
  ["photo", cleanMediaPhoto, "is not a small embedded image"],
  ["thumbnail_url", cleanMediaThumbnail, "is not a safe picture link"],
  ["video_url", cleanMediaVideo, "is not a web link"],
];

/** Validate rows against a schema, keeping only known fields. Throws on the first bad row. */
function checkRows(table: string, raw: unknown, schema: Schema, key = "id"): Record<string, unknown>[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`"${table}" must be a list`);
  const rows = raw.map((r, i) => {
    if (!isObj(r)) throw new Error(`${table} row ${i + 1} is not an object`);
    const out: Record<string, unknown> = {};
    for (const [field, kind] of Object.entries(schema)) {
      const res = checkField(r[field], kind);
      if (!res.ok) throw new Error(`${table} row ${i + 1}: "${field}" ${res.why}`);
      if (res.value !== undefined) out[field] = res.value;
    }
    return out;
  });
  uniqueBy(table, rows, (r) => r[key] as string, key);
  return rows;
}

function uniqueBy<T>(table: string, rows: T[], key: (r: T) => string, what: string) {
  const seen = new Set<string>();
  for (const r of rows) {
    const k = key(r);
    if (seen.has(k)) throw new Error(`${table} has two entries with the same ${what} (${k})`);
    seen.add(k);
  }
}

/** Food log rows, checked the same way as pulled ones. Throws on the first bad row. */
function checkFood<T extends { id: string }>(table: string, raw: unknown, clean: (r: Record<string, unknown>) => T | null): T[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`"${table}" must be a list`);
  const rows = raw.map((r, i) => {
    const row = isObj(r) ? clean(r) : null;
    if (!row) throw new Error(`${table} row ${i + 1} is not valid`);
    return row;
  });
  uniqueBy(table, rows, (r) => r.id, "id");
  return rows;
}

export type ParseResult = { ok: true; backup: Backup } | { ok: false; error: string };

/**
 * Parse and fully validate a backup file. Nothing is written here: a file is
 * either entirely valid or rejected with a readable reason.
 */
export function parseBackup(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file is not valid JSON." };
  }
  try {
    if (!isObj(data) || data.format !== BACKUP_FORMAT) throw new Error("This is not a Lift backup file.");
    if (typeof data.version !== "number" || !Number.isInteger(data.version) || data.version < 1)
      throw new Error("The backup has no valid version number.");
    if (data.version > BACKUP_VERSION) throw new Error("This backup was made by a newer version of Lift. Update the app first.");
    if (typeof data.exported_at !== "string") throw new Error("The backup has no export date.");
    const t = data.tables;
    if (!isObj(t)) throw new Error("The backup has no data tables.");

    const rowTables = {} as Record<RowTable, Record<string, unknown>[]>;
    for (const name of Object.keys(SCHEMAS) as RowTable[]) rowTables[name] = checkRows(name, t[name], SCHEMAS[name]);

    const photos = checkRows("photos", t.photos, PHOTO_SCHEMA) as ExportedPhoto[];
    photos.forEach((p, i) => {
      if (!DATA_URL.test(p.image)) throw new Error(`photos row ${i + 1}: "image" is not an embedded image`);
    });

    const meal_photos = checkRows("meal_photos", t.meal_photos, { id: "string", image: "string" }) as ExportedMealPhoto[];
    meal_photos.forEach((p, i) => {
      if (!DATA_URL.test(p.image)) throw new Error(`meal_photos row ${i + 1}: "image" is not an embedded image`);
    });

    if (t.meta !== undefined && !Array.isArray(t.meta)) throw new Error(`"meta" must be a list`);
    const meta: MetaEntry[] = ((t.meta as unknown[] | undefined) ?? []).map((m, i) => {
      if (!isObj(m) || typeof m.key !== "string" || m.key.length === 0) throw new Error(`meta row ${i + 1} has no key`);
      if (m.value === undefined) throw new Error(`meta row ${i + 1} ("${m.key}") has no value`);
      return { key: m.key, value: m.value };
    });
    uniqueBy("meta", meta, (m) => m.key, "key");

    const exercise_renames = checkRows("exercise_renames", t.exercise_renames, RENAME_SCHEMA, "exercise_id");
    exercise_renames.forEach((r, i) => {
      if (Number.isNaN(Date.parse(r.updated_at as string))) throw new Error(`exercise_renames row ${i + 1}: "updated_at" is not a date`);
    });

    const exercise_media = checkRows("exercise_media", t.exercise_media, MEDIA_SCHEMA, "exercise_id");
    exercise_media.forEach((r, i) => {
      if (Number.isNaN(Date.parse(r.updated_at as string))) throw new Error(`exercise_media row ${i + 1}: "updated_at" is not a date`);
      for (const [field, ok, why] of MEDIA_CHECKS) {
        if (r[field] !== null && ok(r[field]) === null) throw new Error(`exercise_media row ${i + 1}: "${field}" ${why}`);
      }
    });

    if (t.catch_up_weeks !== undefined && !Array.isArray(t.catch_up_weeks)) throw new Error(`"catch_up_weeks" must be a list`);
    // The plan inside is cleaned the same way as a pulled one: bad entries are dropped, never stored.
    const catch_up_weeks = ((t.catch_up_weeks as unknown[] | undefined) ?? []).map((r, i) => {
      const row = isObj(r) ? catchUpWeekFromRemote(r) : null;
      if (!row) throw new Error(`catch_up_weeks row ${i + 1} has no valid week or change time`);
      if (weekTooBig(row.data)) throw new Error(`catch_up_weeks row ${i + 1} is too big`);
      return row;
    });
    uniqueBy("catch_up_weeks", catch_up_weeks, (r) => r.week, "week");

    const meals = checkFood("meals", t.meals, mealFromRemote);
    const foods = checkFood("foods", t.foods, userFoodFromRemote);
    const food_settings = checkFood("food_settings", t.food_settings, foodSettingsFromRemote);

    const tables = { ...rowTables, photos, meta, exercise_renames, exercise_media, catch_up_weeks, meals, foods, food_settings, meal_photos } as unknown as BackupTables;
    // Mirrors the local store's own rules: one measurement per type per day, one plan per day.
    uniqueBy("measurements", tables.measurements, (m) => `${m.type} ${m.date}`, "type and date");
    uniqueBy("planned_days", tables.planned_days, (d) => d.date, "date");

    return { ok: true, backup: { format: BACKUP_FORMAT, version: data.version, exported_at: data.exported_at, tables } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The backup file is not valid." };
  }
}

/** Whether the file holds exercise names, in the table or (older files) as the meta entry. */
const hasRenames = (b: Backup) => (b.tables.exercise_renames ?? []).length > 0 || b.tables.meta.some((m) => m.key === LEGACY_RENAMES_KEY);

export const backupCounts = (b: Backup) => {
  const counts = Object.fromEntries(BACKUP_TABLES.map((t) => [t, (b.tables[t] ?? []).length])) as Record<BackupTable, number>;
  // Renames count as one settings entry, whichever way the file holds them.
  counts.meta = b.tables.meta.filter((m) => m.key !== LEGACY_RENAMES_KEY && m.key !== LEGACY_NEXT_TARGETS_KEY).length + (hasRenames(b) ? 1 : 0);
  return counts;
};

// ---------- Import ----------

export type ImportSummary = { added: Record<BackupTable, number>; skipped: Record<BackupTable, number> };

const zero = () => Object.fromEntries(BACKUP_TABLES.map((t) => [t, 0])) as Record<BackupTable, number>;

/** Rows whose id is not already stored in `table`. */
async function missing<T extends { id: string }>(table: { bulkGet(keys: string[]): Promise<unknown[]> }, rows: T[]) {
  const found = await table.bulkGet(rows.map((r) => r.id));
  return rows.filter((_, i) => found[i] === undefined);
}

/**
 * Restore a validated backup. Additive and idempotent:
 * - rows whose id already exists here are kept as they are (never overwritten);
 * - children (workout exercises, sets, routine exercises) are only added under a
 *   workout or routine this import adds, so a local workout never gains extra sets;
 * - a measurement for a type and day already logged here, or a plan for a day
 *   already planned here, is skipped;
 * - settings, goals and other preferences are only added if not set here;
 * - exercise names merge exercise by exercise: a name (or reset) this device
 *   already has for an exercise wins. Older files hold them as the meta entry
 *   "renames", which is read the same way and never stored as meta. Each keeps
 *   its change time (export time for older files), so a newer name on the
 *   server still wins after sync;
 * - exercise pictures are added only for exercises with no picture row here
 *   (a picture or removal made on this device wins), keeping their change time;
 * - a Catch up week is added only when this device has none for that week,
 *   keeping its change time;
 * - meals, the user's own foods and the food settings are added only when this
 *   device has no such row (one deleted here stays deleted), keeping their
 *   change time. A meal photo is added to a meal that is here and has none.
 * Everything is written in one transaction. Importing the same file twice adds
 * nothing the second time.
 */
export async function importBackup(backup: Backup): Promise<ImportSummary> {
  const t = backup.tables;
  const added = zero();
  const skipped = zero();
  const queue: Parameters<typeof enqueue>[0] = [];
  const up = (table: SyncTable, rows: object[]) =>
    rows.forEach((row) => queue.push({ table, op: "upsert", row: { ...(row as Record<string, unknown>) } }));

  await db.transaction(
    "rw",
    [
      db.workouts,
      db.workout_exercises,
      db.sets,
      db.measurements,
      db.photos,
      db.custom_exercises,
      db.routines,
      db.routine_exercises,
      db.planned_days,
      db.meta,
      db.exercise_renames,
      db.exercise_media,
      db.catch_up_weeks,
      db.meals,
      db.foods,
      db.food_settings,
      db.meal_photos,
      db.outbox,
    ],
    async () => {
      const workouts = await missing(db.workouts, t.workouts);
      const newWorkouts = new Set(workouts.map((w) => w.id));
      const wes = (await missing(db.workout_exercises, t.workout_exercises)).filter((e) => newWorkouts.has(e.workout_id));
      const newWes = new Set(wes.map((e) => e.id));
      const sets = (await missing(db.sets, t.sets)).filter((s) => newWes.has(s.workout_exercise_id));

      const routines = await missing(db.routines, t.routines);
      const newRoutines = new Set(routines.map((r) => r.id));
      const res = (await missing(db.routine_exercises, t.routine_exercises)).filter((e) => newRoutines.has(e.routine_id));

      const measurements: MeasurementRow[] = [];
      for (const m of await missing(db.measurements, t.measurements)) {
        if (!(await db.measurements.where("[type+date]").equals([m.type, m.date]).first())) measurements.push(m);
      }
      const days: PlannedDayRow[] = [];
      for (const d of await missing(db.planned_days, t.planned_days)) {
        if (!(await db.planned_days.where("date").equals(d.date).first())) days.push(d);
      }

      const customs = await missing(db.custom_exercises, t.custom_exercises);
      const photos = await missing(db.photos, t.photos);

      const meta: MetaEntry[] = [];
      for (const m of t.meta) {
        // Next targets are short-lived and now live in their own synced table, so an older file's entry is not restored.
        if (EXCLUDED_META_KEYS.includes(m.key) || m.key === LEGACY_RENAMES_KEY || m.key === LEGACY_NEXT_TARGETS_KEY) continue;
        if ((await db.meta.get(m.key)) === undefined) meta.push(m);
      }

      // The file's table first, then an older file's meta map for exercises it does not name.
      const fileRenames = new Map((t.exercise_renames ?? []).map((r) => [r.exercise_id, { ...r, name: r.name?.trim() || null }]));
      const legacy = t.meta.find((m) => m.key === LEGACY_RENAMES_KEY);
      for (const r of legacyRenames(legacy?.value, backup.exported_at)) if (!fileRenames.has(r.exercise_id)) fileRenames.set(r.exercise_id, r);
      const candidates = [...fileRenames.values()].filter((r) => !!r.name);
      const localRenames = await db.exercise_renames.bulkGet(candidates.map((r) => r.exercise_id));
      const renames = candidates
        .filter((_, i) => localRenames[i] === undefined)
        .map((r) => ({ ...r, updated_at: new Date(Date.parse(r.updated_at)).toISOString() }));

      await db.workouts.bulkAdd(workouts);
      await db.workout_exercises.bulkAdd(wes);
      await db.sets.bulkAdd(sets);
      await db.routines.bulkAdd(routines);
      await db.routine_exercises.bulkAdd(res);
      await db.measurements.bulkAdd(measurements);
      await db.planned_days.bulkAdd(days);
      await db.custom_exercises.bulkAdd(customs);
      await db.photos.bulkAdd(
        photos.map((p) => {
          const row = { id: p.id, taken_at: p.taken_at, pose: p.pose, blob: dataUrlToBlob(p.image) };
          const workoutId = photoWorkoutId(p);
          // The link is an extra field on the row (no schema change), as the Finish screen writes it.
          return workoutId ? { ...row, workout_id: workoutId } : row;
        }),
      );
      // Rows with nothing in them (removals) are never restored.
      const mediaRows = (t.exercise_media ?? []).filter((r) => hasMedia(r));
      const localMedia = await db.exercise_media.bulkGet(mediaRows.map((r) => r.exercise_id));
      const media = mediaRows
        .filter((_, i) => localMedia[i] === undefined)
        .map((r) => ({ ...r, updated_at: new Date(Date.parse(r.updated_at)).toISOString() }));

      const weekRows = t.catch_up_weeks ?? [];
      const localWeeks = await db.catch_up_weeks.bulkGet(weekRows.map((r) => r.week));
      const weeks = weekRows.filter((_, i) => localWeeks[i] === undefined);

      // A meal whose photo is in the file uploads it again: the server's copy may be gone, or be another account's.
      const withPhoto = new Set((t.meal_photos ?? []).map((p) => p.id));
      const meals = (await missing(db.meals, (t.meals ?? []).filter((r) => !r.deleted_at))).map((m) => (withPhoto.has(m.id) ? { ...m, photo_path: null } : m));
      const foods = await missing(db.foods, (t.foods ?? []).filter((r) => !r.deleted_at));
      const foodSettings = await missing(db.food_settings, t.food_settings ?? []);

      await db.meals.bulkAdd(meals);
      const freePhotos = await missing(db.meal_photos, t.meal_photos ?? []);
      const photoMeals = await db.meals.bulkGet(freePhotos.map((p) => p.id));
      const mealPhotos = freePhotos.filter((_, i) => photoMeals[i] && !photoMeals[i].deleted_at);
      await db.meal_photos.bulkAdd(mealPhotos.map((p) => ({ id: p.id, blob: dataUrlToBlob(p.image) })));
      await db.foods.bulkAdd(foods);
      await db.food_settings.bulkAdd(foodSettings);
      await db.meta.bulkAdd(meta);
      await db.catch_up_weeks.bulkAdd(weeks);
      await db.exercise_renames.bulkAdd(renames);
      await db.exercise_media.bulkAdd(media);

      const written: Record<BackupTable, unknown[]> = {
        workouts,
        workout_exercises: wes,
        sets,
        measurements,
        photos,
        custom_exercises: customs,
        routines,
        routine_exercises: res,
        planned_days: days,
        exercise_media: media,
        catch_up_weeks: weeks,
        meals,
        foods,
        food_settings: foodSettings,
        meal_photos: mealPhotos,
        meta,
      };
      for (const name of BACKUP_TABLES) {
        added[name] = written[name].length;
        skipped[name] = (t[name] ?? []).length - written[name].length;
      }
      // Renames are one settings entry (backupCounts): added when any name was.
      added.meta = meta.length + (renames.length ? 1 : 0);
      skipped.meta = backupCounts(backup).meta - added.meta;

      up("workouts", workouts);
      up("workout_exercises", wes);
      up("sets", sets);
      up("measurements", measurements);
      up("routines", routines);
      up("routine_exercises", res);
      up("planned_days", days);
      up("exercise_renames", renames);
      up("exercise_media", media);
      up("catch_up_weeks", weeks);
      up("meals", meals);
      up("foods", foods);
      up("food_settings", foodSettings);
      // A user's own exercises live in the shared `exercises` table; `custom` is a local-only marker.
      for (const c of customs) {
        const row: Record<string, unknown> = { ...c };
        delete row.custom;
        queue.push({ table: "exercises", op: "upsert", row });
      }
      // Queue the new rows for sync in the same transaction as the writes, so a
      // pull can never drop them between the two.
      if (queue.length) await enqueue(queue);
    },
  );

  return { added, skipped };
}
