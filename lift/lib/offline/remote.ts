/**
 * Pure row mapping between the local Dexie store (lib/offline/db.ts) and the
 * Supabase tables (supabase/migrations/0001_init.sql + 0002_app_drift.sql).
 * No Dexie, no network: shared by sync.ts and photoSync.ts and unit tested.
 */
import { cleanThumbnail, MAX_URL } from "../social/oembed";
import { MUSCLE_GROUPS } from "../muscles";
import { NUTRIENTS, VITAMINS_AND_MINERALS, type NutrientKey, type Nutrients } from "../food/types";
import type {
  ActivityLevel,
  AiGuess,
  CatchUpAddedDay,
  CatchUpPlanItem,
  CatchUpWeekData,
  CatchUpWeekRow,
  CustomExerciseRow,
  Diet,
  ExerciseMediaRow,
  ExerciseRenameRow,
  FoodSettingsRow,
  MealIngredient,
  MealRow,
  MealSource,
  MeasurementRow,
  NextTargetRow,
  PlannedDayRow,
  RoutineExerciseRow,
  RoutineRow,
  SkipReason,
  Supplement,
  SupplementPeriod,
  SyncTable,
  UserFoodRow,
} from "./db";

type Row = Record<string, unknown>;

/**
 * The row the outbox sends for `table`. Fills columns the server would
 * otherwise keep stale on an upsert (PostgREST only updates the columns sent):
 * - exercises: owned by the user, local-only `custom` marker dropped, `deleted_at` null (not deleted);
 * - planned_days: `was_marked` always explicit (the app deletes the field to clear it); `reminder_time` only when set or cleared (null);
 * - routines: `split_day_id` always explicit (absent = unassigned);
 * - exercise_renames: only its own columns, owned by the user, `name` null for a reset;
 * - exercise_media: only its own columns, owned by the user, unsafe fields sent as null;
 * - catch_up_weeks: only its own columns, owned by the user, the plan cleaned (cleanCatchUpData);
 * - next_targets: only its own columns, owned by the user, `target` null for a clear (cleanNextTarget);
 * - meals, foods, food_settings: cleaned, owned by the user, a photo path only inside the user's own folder.
 *   They are checked when written, so a row that does not clean is sent as it is: the server refuses it and
 *   it is listed under Profile > Sync, never changed quietly.
 */
export function toRemoteRow(table: SyncTable, row: Row, uid: string): Row {
  if (table === "next_targets") {
    return { user_id: uid, exercise_id: row.exercise_id, target: cleanNextTarget(row.target), updated_at: row.updated_at };
  }
  if (table === "meals") {
    const meal = mealFromRemote(row) ?? row;
    return { ...meal, photo_path: isOwnPhotoPath(uid, meal.photo_path) ? meal.photo_path : null, user_id: uid };
  }
  if (table === "foods") return { ...(userFoodFromRemote(row) ?? row), user_id: uid };
  if (table === "food_settings") {
    const out: Row = { ...(foodSettingsFromRemote(row) ?? row), user_id: uid };
    delete out.id;
    return out;
  }
  if (table === "catch_up_weeks") {
    return { user_id: uid, week: row.week, data: cleanCatchUpData(row.data), updated_at: row.updated_at };
  }
  if (table === "exercise_renames") {
    return { user_id: uid, exercise_id: row.exercise_id, name: typeof row.name === "string" && row.name ? row.name : null, updated_at: row.updated_at };
  }
  if (table === "exercise_media") {
    return {
      user_id: uid,
      exercise_id: row.exercise_id,
      photo: cleanMediaPhoto(row.photo),
      thumbnail_url: cleanMediaThumbnail(row.thumbnail_url),
      video_url: cleanMediaVideo(row.video_url),
      updated_at: row.updated_at,
    };
  }
  if (table === "exercises") {
    const rest: Row = { ...row };
    delete rest.custom;
    // An upsert is a live exercise: it undoes a soft delete (0010), never makes one.
    return { ...rest, owner_id: uid, deleted_at: null };
  }
  if (table === "planned_days") {
    // reminder_time is sent only when set, or as null when it was cleared. A row that never had one leaves the
    // column out, so a database without migration 0005 keeps accepting every other planned day write.
    const { reminder_time: at, ...rest } = row;
    return { ...rest, was_marked: row.was_marked === true, ...(time(at) ? { reminder_time: time(at) } : at === null ? { reminder_time: null } : {}) };
  }
  if (table === "routines") return { ...row, split_day_id: typeof row.split_day_id === "string" && row.split_day_id ? row.split_day_id : null };
  return row;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown, d = 0): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : d;
};
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** "HH:MM" (a server time column may add seconds), or null. */
const time = (v: unknown): string | null => (typeof v === "string" && TIME_RE.test(v.slice(0, 5)) ? v.slice(0, 5) : null);
const date = (v: unknown): string | null => (typeof v === "string" && DATE_RE.test(v.slice(0, 10)) ? v.slice(0, 10) : null);

const PLAN_STATUS = ["planned", "done", "skipped", "moved"] as const;
const SKIPS: readonly SkipReason[] = ["busy", "tired", "sore", "sick", "injury", "travel", "rest", "other"];

/** Server planned_days row to the local shape, or null when unusable. */
export function plannedDayFromRemote(r: Row): PlannedDayRow | null {
  const id = str(r.id);
  const d = date(r.date);
  if (!id || !d) return null;
  const status = (PLAN_STATUS as readonly unknown[]).includes(r.status) ? (r.status as PlannedDayRow["status"]) : "planned";
  const out: PlannedDayRow = {
    id,
    date: d,
    routine_id: str(r.routine_id),
    status,
    workout_id: str(r.workout_id),
    skip_reason: (SKIPS as readonly unknown[]).includes(r.skip_reason) ? (r.skip_reason as SkipReason) : null,
    skip_note: str(r.skip_note),
    moved_to: date(r.moved_to),
    moved_from: date(r.moved_from),
    created_at: str(r.created_at) ?? new Date(0).toISOString(),
  };
  if (r.was_marked === true) out.was_marked = true;
  const at = time(r.reminder_time);
  if (at) out.reminder_time = at;
  return out;
}

/** True when `a` should be kept over `b` for the same date: "done" wins, then the newest. */
function beats(a: PlannedDayRow, b: PlannedDayRow): boolean {
  const done = (r: PlannedDayRow) => (r.status === "done" ? 1 : 0);
  if (done(a) !== done(b)) return done(a) > done(b);
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id > b.id;
}

/**
 * The local planned_days store has a unique `date`. Two devices can each mark
 * the same date before syncing, leaving two server rows: keep one per date
 * (a "done" day wins, then the newest).
 */
export function dedupePlannedDays(rows: readonly PlannedDayRow[]): PlannedDayRow[] {
  return splitPlannedDays(rows).keep;
}

/** dedupePlannedDays plus the rows that lost, so the caller can delete them on the server. */
export function splitPlannedDays(rows: readonly PlannedDayRow[]): { keep: PlannedDayRow[]; losers: PlannedDayRow[]; relinked: PlannedDayRow[] } {
  const byDate = new Map<string, PlannedDayRow>();
  const losers: PlannedDayRow[] = [];
  for (const r of rows) {
    const cur = byDate.get(r.date);
    if (!cur) byDate.set(r.date, r);
    else if (beats(r, cur)) {
      losers.push(cur);
      byDate.set(r.date, r);
    } else losers.push(r);
  }
  // Never lose a workout link: a winner without one takes a loser's.
  // When winner and loser link DIFFERENT workouts, the winner keeps its own and
  // the loser's link is not carried over: a planned day has one workout_id
  // column (local store and server), and the date is unique locally. Nothing is
  // lost: the loser's workout itself is never deleted (workouts are separate
  // rows), it stays in History and in every stat; only the planner tile for
  // that date points at one of the two sessions. (BLK-04, documented by design.)
  // The same goes for the day's own reminder time.
  const relinked = new Map<string, PlannedDayRow>();
  for (const l of losers) {
    const w = byDate.get(l.date)!;
    const link = !w.workout_id && !!l.workout_id;
    const at = time(l.reminder_time);
    const carryTime = !time(w.reminder_time) && !!at;
    if (!link && !carryTime) continue;
    const next: PlannedDayRow = { ...w, ...(link ? { workout_id: l.workout_id } : {}), ...(carryTime ? { reminder_time: at } : {}) };
    byDate.set(l.date, next);
    relinked.set(next.id, next);
  }
  return { keep: [...byDate.values()], losers, relinked: [...relinked.values()] };
}

export function routineFromRemote(r: Row): RoutineRow | null {
  const id = str(r.id);
  const name = str(r.name);
  if (!id || !name) return null;
  const out: RoutineRow = {
    id,
    name,
    day_label: str(r.day_label),
    source: r.source === "ai" || r.source === "social" ? r.source : "manual",
    kind: r.kind === "mini" ? "mini" : "routine",
    source_url: str(r.source_url),
    platform: r.platform === "tiktok" || r.platform === "instagram" || r.platform === "youtube" ? r.platform : null,
    thumbnail_url: str(r.thumbnail_url),
    creator: str(r.creator),
    notes: str(r.notes),
    created_at: str(r.created_at) ?? new Date(0).toISOString(),
  };
  if (typeof r.split_day_id === "string" && r.split_day_id) out.split_day_id = r.split_day_id;
  return out;
}

export function routineExerciseFromRemote(r: Row): RoutineExerciseRow | null {
  const id = str(r.id);
  const routine_id = str(r.routine_id);
  const exercise_id = str(r.exercise_id);
  if (!id || !routine_id || !exercise_id) return null;
  return {
    id,
    routine_id,
    exercise_id,
    position: num(r.position),
    target_sets: num(r.target_sets, 3),
    target_reps: str(r.target_reps) ?? "8-12",
  };
}

export function measurementFromRemote(r: Row): MeasurementRow | null {
  const id = str(r.id);
  const type = str(r.type);
  const d = date(r.date);
  const value = num(r.value, NaN);
  if (!id || !type || !d || !Number.isFinite(value)) return null;
  return { id, type, value, date: d };
}

/** Server exercises row to the local custom exercise, or null when unusable or deleted (deleted_at, 0010). */
export function customExerciseFromRemote(r: Row): CustomExerciseRow | null {
  const id = str(r.id);
  const name = str(r.name);
  if (!id || !name || !id.startsWith("custom-") || r.deleted_at != null) return null;
  const out: CustomExerciseRow = {
    id,
    name,
    muscle_groups: strArr(r.muscle_groups),
    secondary_groups: strArr(r.secondary_groups),
    equipment: str(r.equipment) ?? "Other",
    category: str(r.category) ?? "strength",
    mechanic: str(r.mechanic),
    force: str(r.force),
    level: str(r.level) ?? "beginner",
    instructions: strArr(r.instructions),
    image_urls: strArr(r.image_urls),
    tiktok_url: str(r.tiktok_url) ?? "",
    custom: true,
  };
  const video = str(r.video_url);
  if (video) out.video_url = video;
  return out;
}

/** Ids of the user's own exercises deleted on some device (deleted_at set, 0010): pull removes them here. */
export function deletedCustomExerciseIds(rows: readonly Row[]): string[] {
  return rows.filter((r) => r.deleted_at != null && typeof r.id === "string" && r.id.startsWith("custom-")).map((r) => r.id as string);
}

/** The server has no exercises.deleted_at yet (migration 0010 not applied): an error naming the column. */
export function isMissingDeletedAt(error: { code?: unknown; message?: unknown } | null | undefined): boolean {
  return !!error && typeof error.message === "string" && /deleted_at/.test(error.message);
}

/** The server has no meals.ai_guess yet (migration 0015 not applied). A check that refuses the value also names it, so the code decides. */
export function isMissingAiGuess(error: { code?: unknown; message?: unknown } | null | undefined): boolean {
  return !!error && (error.code === "42703" || error.code === "PGRST204") && typeof error.message === "string" && /ai_guess/.test(error.message);
}

// ---------- Exercise renames ----------

/** A valid time as a canonical ISO string (so two rows compare as text and as time), or null. */
const isoTime = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** Server exercise_renames row to the local shape (name null = reset), or null when unusable. */
export function renameFromRemote(r: Row): ExerciseRenameRow | null {
  const exercise_id = str(r.exercise_id);
  const updated_at = isoTime(r.updated_at);
  if (!exercise_id || !updated_at) return null;
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : null;
  return { exercise_id, name, updated_at };
}

/**
 * True when the server row `incoming` should replace the local `current` for
 * the same exercise: the later change wins, and a tie goes to the server row
 * (the server keeps the first of two equal times), so every device converges.
 */
export function isNewerRename(incoming: Pick<ExerciseRenameRow, "updated_at">, current: Pick<ExerciseRenameRow, "updated_at"> | undefined): boolean {
  if (!current) return true;
  return Date.parse(incoming.updated_at) >= (Date.parse(current.updated_at) || 0);
}

/** Change time given to renames copied from the old meta key: older than any real change. */
export const LEGACY_RENAME_TIME = new Date(0).toISOString();

/**
 * Rows for the renames map the app kept in meta ("renames": exercise id -> name)
 * before they had their own table: still found in older backups and read once
 * by the Dexie upgrade. Entries that are not non-empty text are dropped. `at`
 * becomes their change time (an invalid one counts as the oldest possible).
 */
export function legacyRenames(value: unknown, at: unknown): ExerciseRenameRow[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const updated_at = isoTime(at) ?? new Date(0).toISOString();
  const out: ExerciseRenameRow[] = [];
  for (const [exercise_id, name] of Object.entries(value as Row)) {
    if (exercise_id && typeof name === "string" && name.trim()) out.push({ exercise_id, name: name.trim(), updated_at });
  }
  return out;
}

/** The names in effect (exercise id -> name), leaving out resets. */
export function renameMap(rows: readonly ExerciseRenameRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) if (r.name) out[r.exercise_id] = r.name;
  return out;
}

// ---------- Exercise pictures and video links ----------

/**
 * Tables with one row per key, merged by change time and
 * never deleted: exercise_renames (0006), exercise_media (0007) and
 * next_targets (0012), keyed by exercise id, and catch_up_weeks (0009), keyed by
 * week. The food tables (0013) follow the same rules but do have an `id`.
 */
export const PER_EXERCISE_TABLES: readonly SyncTable[] = ["exercise_renames", "exercise_media", "catch_up_weeks", "next_targets", "meals", "foods", "food_settings"];
/** The food log's tables (0013): isPerExercise too, but keyed by id. */
const FOOD_TABLES: readonly unknown[] = ["meals", "foods", "food_settings"];
export const isPerExercise = (table: unknown): boolean => (PER_EXERCISE_TABLES as readonly unknown[]).includes(table);
/** The key column of a per-key table (isPerExercise). */
export const perKeyColumn = (table: unknown): "id" | "week" | "exercise_id" => (FOOD_TABLES.includes(table) ? "id" : table === "catch_up_weeks" ? "week" : "exercise_id");

/** Largest stored picture as a data URL, in characters: the same cap as downloaded covers. */
export const MAX_MEDIA_IMAGE = 300_000;
const IMAGE_DATA_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** A jpeg, png or webp data URL within MAX_MEDIA_IMAGE, or null. */
export function cleanMediaPhoto(v: unknown): string | null {
  return typeof v === "string" && v.length <= MAX_MEDIA_IMAGE && IMAGE_DATA_URL.test(v) ? v : null;
}

/** A video cover: a small image data URL or an https link without credentials, or null. */
export function cleanMediaThumbnail(v: unknown): string | null {
  return cleanMediaPhoto(v) ?? cleanThumbnail(v);
}

/** An absolute http(s) link without credentials, within the link cap, or null (no javascript:, data: and the like). */
export function cleanMediaVideo(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > MAX_URL || /[\s\u0000-\u001f\u007f-\u009f]/u.test(s)) return null;
  try {
    const u = new URL(s);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
    return u.href.length <= MAX_URL ? u.href : null;
  } catch {
    return null;
  }
}

/** True when the row holds a picture or a link (false for a removal). */
export const hasMedia = (r: Pick<ExerciseMediaRow, "photo" | "thumbnail_url" | "video_url"> | undefined): boolean =>
  !!(r && (r.photo || r.thumbnail_url || r.video_url));

/** Server exercise_media row to the local shape, or null when unusable. Unsafe fields become null. */
export function mediaFromRemote(r: Row): ExerciseMediaRow | null {
  const exercise_id = str(r.exercise_id);
  const updated_at = isoTime(r.updated_at);
  if (!exercise_id || !updated_at) return null;
  return {
    exercise_id,
    photo: cleanMediaPhoto(r.photo),
    thumbnail_url: cleanMediaThumbnail(r.thumbnail_url),
    video_url: cleanMediaVideo(r.video_url),
    updated_at,
  };
}

/** What the catalogue shows for an exercise: the picture (photo before cover) and the video link. */
export type MediaOverride = { image: string | null; video_url: string | null };

/** The pictures and links in effect (exercise id -> override), leaving out removals. */
export function mediaMap(rows: readonly ExerciseMediaRow[]): Record<string, MediaOverride> {
  const out: Record<string, MediaOverride> = {};
  for (const r of rows) {
    const image = cleanMediaPhoto(r.photo) ?? cleanMediaThumbnail(r.thumbnail_url);
    const video_url = cleanMediaVideo(r.video_url);
    if (image || video_url) out[r.exercise_id] = { image, video_url };
  }
  return out;
}

/**
 * True when the server has no such table (PostgREST PGRST205, Postgres 42P01,
 * or HTTP 404): the app was deployed before the migration that adds it.
 */
export function isMissingTable(error: { code?: unknown } | null | undefined, status?: number): boolean {
  const code = typeof error?.code === "string" ? error.code : "";
  return code === "PGRST205" || code === "42P01" || status === 404;
}

// ---------- Catch up weeks ----------

/** Caps that keep a stored week small whatever a device or a file sends. */
const MAX_PLAN_ITEMS = 60;
const MAX_KEYS = 200;
const MAX_ID = 200;
const MAX_SETS_STORED = 100;
/**
 * Most a week's data may take as JSON text on the device. The database refuses
 * more than 64 KiB (0009); stored binary JSON can be larger than its text, so the
 * device keeps well under that and never writes or imports a bigger week.
 */
export const MAX_WEEK_BYTES = 32_768;
export const weekTooBig = (data: unknown): boolean => new TextEncoder().encode(JSON.stringify(data)).length > MAX_WEEK_BYTES;

const shortStr = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length <= MAX_ID ? v : null);
const count = (v: unknown, max = MAX_SETS_STORED): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : null);
const isMuscle = (v: unknown): v is string => (MUSCLE_GROUPS as readonly unknown[]).includes(v);
const entries = (v: unknown): [string, unknown][] => (v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v as Row).slice(0, MAX_KEYS) : []);

function cleanPlanItem(v: unknown): CatchUpPlanItem | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Row;
  const exercise_id = shortStr(r.exercise_id);
  const d = date(r.date);
  const sets = count(r.sets);
  if (!exercise_id || !d || !sets || !isMuscle(r.muscle)) return null;
  return {
    exercise_id,
    muscle: r.muscle,
    date: d,
    sets,
    reason: typeof r.reason === "string" ? r.reason.slice(0, MAX_ID) : "",
    in_routine: r.in_routine === true,
    also: Array.isArray(r.also) ? r.also.filter(isMuscle) : [],
  };
}

function cleanAddedDay(v: unknown): CatchUpAddedDay | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Row;
  const routine_id = shortStr(r.routine_id);
  const sets = count(r.sets, 1000);
  if (!routine_id || sets === null) return null;
  const out: CatchUpAddedDay = { routine_id, sets };
  const base = shortStr(r.base_id);
  if (base) {
    out.base_id = base;
    if (typeof r.base_sig === "string" && r.base_sig.length <= 20_000) out.base_sig = r.base_sig;
    if (typeof r.copy_sig === "string" && r.copy_sig.length <= 20_000) out.copy_sig = r.copy_sig;
    if (Array.isArray(r.extra)) {
      out.extra = r.extra.slice(0, MAX_PLAN_ITEMS).flatMap((e) => {
        const x = e && typeof e === "object" ? (e as Row) : {};
        const exercise_id = shortStr(x.exercise_id);
        const target_sets = count(x.target_sets);
        const target_reps = shortStr(x.target_reps);
        if (!exercise_id || !target_sets || !target_reps) return [];
        return [x.plus === true ? { exercise_id, target_sets, target_reps, plus: true } : { exercise_id, target_sets, target_reps }];
      });
    }
  }
  return out;
}

/**
 * A Catch up week's data with only what the app can use: unknown fields, bad
 * entries and anything past the caps are dropped, never the whole week.
 */
export function cleanCatchUpData(v: unknown): CatchUpWeekData {
  const r = v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
  let plan: CatchUpWeekData["plan"] = null;
  if (r.plan && typeof r.plan === "object") {
    const p = r.plan as Row;
    const trainingDays = Array.isArray(p.trainingDays) ? [...new Set(p.trainingDays.map(date).filter((d): d is string => !!d))].slice(0, 7) : [];
    const additions = Array.isArray(p.additions) ? p.additions.slice(0, MAX_PLAN_ITEMS).map(cleanPlanItem).filter((a): a is CatchUpPlanItem => !!a) : [];
    plan = { trainingDays, additions };
    if (Array.isArray(p.unmet)) {
      plan.unmet = p.unmet.slice(0, MUSCLE_GROUPS.length).flatMap((u) => {
        const x = u && typeof u === "object" ? (u as Row) : {};
        const sets = typeof x.sets === "number" && Number.isFinite(x.sets) && x.sets > 0 && x.sets <= MAX_SETS_STORED ? x.sets : 0;
        return isMuscle(x.muscle) && sets ? [{ muscle: x.muscle, sets }] : [];
      });
    }
  }
  const swaps: Record<string, string> = {};
  for (const [k, pick] of entries(r.swaps)) if (k.length <= MAX_ID && shortStr(pick)) swaps[k] = pick as string;
  const added: Record<string, CatchUpAddedDay> = {};
  for (const [k, day] of entries(r.added)) {
    const a = date(k) === k ? cleanAddedDay(day) : null;
    if (a) added[k] = a;
  }
  const done = Array.isArray(r.done) ? [...new Set(r.done.filter((k): k is string => typeof k === "string" && k.length <= 2 * MAX_ID))].slice(0, MAX_KEYS) : [];
  return { plan, swaps, added, done };
}

/** Server catch_up_weeks row to the local shape, or null when unusable. */
export function catchUpWeekFromRemote(r: Row): CatchUpWeekRow | null {
  const week = date(r.week);
  const updated_at = isoTime(r.updated_at);
  if (!week || !updated_at) return null;
  return { week, data: cleanCatchUpData(r.data), updated_at };
}

// ---------- Next workout targets ----------

/** A stored set count above this is not a real target. */
const MAX_TARGET_SETS = 20;
const atLeast = (v: unknown, min: number) => typeof v === "number" && Number.isFinite(v) && v >= min;

/**
 * A next workout target (lib/nextTarget.ts) with only the fields the app uses, or
 * null when it is malformed: whole sets from 1 to 20, reps of at least 1, a weight
 * of at least 0, a reason, and the time Use was tapped (kept exactly as stored).
 */
export function cleanNextTarget(v: unknown): NonNullable<NextTargetRow["target"]> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const t = v as Row;
  const sets = t.sets as number;
  if (!(Number.isInteger(sets) && sets >= 1 && sets <= MAX_TARGET_SETS) || !atLeast(t.reps, 1) || !atLeast(t.weight, 0) || typeof t.reason !== "string" || typeof t.set_at !== "string") return null;
  return {
    sets,
    reps: t.reps as number,
    weight: t.weight as number,
    // The app writes short reasons; the cap keeps an odd stored one under the table's 8192 byte limit.
    reason: t.reason.slice(0, 500),
    ...(t.held === true ? { held: true } : {}),
    ...(t.timeOff === true ? { timeOff: true } : {}),
    set_at: t.set_at,
  };
}

/**
 * Server next_targets row to the local shape (target null = cleared), or null when
 * unusable. A malformed target, or one whose Use time is not a time, is ignored,
 * never taken as a clear.
 */
export function nextTargetFromRemote(r: Row): NextTargetRow | null {
  const exercise_id = str(r.exercise_id);
  const updated_at = isoTime(r.updated_at);
  if (!exercise_id || !updated_at) return null;
  if (r.target === null || r.target === undefined) return { exercise_id, target: null, updated_at };
  const target = cleanNextTarget(r.target);
  return target && isoTime(target.set_at) ? { exercise_id, target, updated_at } : null;
}

/**
 * Rows for the targets the app kept in meta ("next_targets": exercise id -> target)
 * before db version 9, read once by the Dexie upgrade. Each keeps the time Use was
 * tapped as its change time; malformed entries are dropped.
 */
export function legacyNextTargets(value: unknown): NextTargetRow[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const out: NextTargetRow[] = [];
  for (const [exercise_id, v] of Object.entries(value as Row)) {
    const target = cleanNextTarget(v);
    const updated_at = target ? isoTime(target.set_at) : null;
    if (exercise_id && target && updated_at) out.push({ exercise_id, target, updated_at });
  }
  return out;
}

// ---------- Food log ----------

/** Same as FOOD_SETTINGS_ID in db.ts (that file imports this one). */
const SETTINGS_ID: FoodSettingsRow["id"] = "food";
/** Caps that keep a row under the size checks of 0013 whatever is typed in. */
export const MAX_INGREDIENTS = 100;
const MAX_FOOD_NAME = 200;
const MAX_FOOD_ID = 100;
const MAX_UNIT_NAME = 40;
const MAX_UNITS = 20;
const MAX_SUPPLEMENTS = 30;
export const MAX_SUPPLEMENT_PERIODS = 500;
const MAX_NEVER_SUGGEST = 100;
const MAX_NEVER_SUGGEST_NAME = 100;
const MAX_SERVES = 100;
const MAX_GRAMS = 100_000;
const MAX_NUTRIENT = 1_000_000;

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SOURCES: readonly MealSource[] = ["search", "saved", "manual", "text", "photo", "barcode"];
const FOOD_KINDS: readonly UserFoodRow["kind"][] = ["manual", "saved", "dish"];
const ACTIVITIES: readonly ActivityLevel[] = ["sedentary", "light", "moderate", "very_active"];
const DIETS: readonly Diet[] = ["anything", "vegetarian", "vegan", "pescatarian"];

const isRow = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (list as readonly unknown[]).includes(v) ? (v as T) : null;
const uuidOf = (v: unknown): string | null => (typeof v === "string" && UUID_RE.test(v.toLowerCase()) ? v.toLowerCase() : null);
/** A number above 0 (or at least 0 with `zero`) and at most `max`. */
const amountOk = (v: unknown, max: number, zero = false): v is number => typeof v === "number" && v <= max && (zero ? v >= 0 : v > 0);
/** Trimmed text of at most `max` characters, without what Postgres cannot store (control characters, half a surrogate pair). Null when empty. */
const foodText = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  return [...v.replace(/\p{Cc}/gu, " ").replace(/\p{Cs}/gu, "").trim()].slice(0, max).join("").trim() || null;
};
/** A list with every entry cleaned, or null when it is not a list, is too long or has an entry that is not usable. */
const cleanAll = <T>(v: unknown, max: number, each: (x: unknown) => T | null): T[] | null => {
  if (!Array.isArray(v) || v.length > max) return null;
  const out = v.map(each);
  return out.some((x) => x === null) ? null : (out as T[]);
};

/** The known nutrients with a usable value. Anything else is left out: missing, never zero. */
function cleanNutrients(v: unknown): Nutrients | null {
  if (!isRow(v)) return null;
  const out: Nutrients = {};
  for (const key of Object.keys(NUTRIENTS) as NutrientKey[]) {
    const value = v[key];
    if (amountOk(value, MAX_NUTRIENT, true)) out[key] = value;
  }
  return out;
}

function cleanIngredient(v: unknown): MealIngredient | null {
  if (!isRow(v)) return null;
  const food_id = foodText(v.food_id, MAX_FOOD_ID);
  const name = foodText(v.name, MAX_FOOD_NAME);
  const unit = foodText(v.unit, MAX_UNIT_NAME);
  const per100 = cleanNutrients(v.per100);
  const { grams, amount } = v;
  if (!food_id || !name || !unit || !per100 || !amountOk(grams, MAX_GRAMS, true) || !amountOk(amount, MAX_GRAMS, true)) return null;
  const out: MealIngredient = { food_id, name, grams, unit, amount, rough: v.rough === true, per100 };
  if (amountOk(v.serves, MAX_SERVES) && v.serves !== 1) out.serves = v.serves;
  return out;
}
const cleanIngredients = (v: unknown) => cleanAll(v, MAX_INGREDIENTS, cleanIngredient);

/** The AI's first guess, or null when there is none or any part of it is unusable. */
function cleanGuess(v: unknown): AiGuess | null {
  if (!isRow(v)) return null;
  const ingredients = cleanIngredients(v.ingredients);
  const missing = cleanAll(v.missing, MAX_INGREDIENTS, (m) => {
    const name = isRow(m) ? foodText(m.name, MAX_FOOD_NAME) : null;
    return name && isRow(m) && amountOk(m.grams, MAX_GRAMS, true) ? { name, grams: m.grams } : null;
  });
  return ingredients && missing ? { ingredients, missing } : null;
}

/** The change time and delete mark, or null when either is not a time. */
function cleanTimes(r: Row): { updated_at: string; deleted_at: string | null } | null {
  const updated_at = isoTime(r.updated_at);
  const deleted_at = r.deleted_at == null ? null : isoTime(r.deleted_at);
  return updated_at && (r.deleted_at == null || deleted_at) ? { updated_at, deleted_at } : null;
}

/**
 * A meal from the server, a backup or a screen in the local shape, or null when any
 * part of it is unusable: dropping one ingredient would quietly change the day's totals.
 * Only an unusable AI guess is left out on its own: the meal does not depend on it.
 */
export function mealFromRemote(r: Row): MealRow | null {
  const id = uuidOf(r.id);
  const d = date(r.date);
  const eaten_at = isoTime(r.eaten_at);
  const name = foodText(r.name, MAX_FOOD_NAME);
  const source = oneOf(SOURCES, r.source);
  const ingredients = cleanIngredients(r.ingredients);
  const times = cleanTimes(r);
  // The round trip refuses days that do not exist, such as 31 February.
  if (!id || !d || isoTime(`${d}T00:00:00Z`)?.slice(0, 10) !== d || !eaten_at || !name || !source || !ingredients || !times || !amountOk(r.serves, MAX_SERVES)) return null;
  const photo_path = typeof r.photo_path === "string" && r.photo_path ? r.photo_path : null;
  const ai_guess = cleanGuess(r.ai_guess);
  return { id, date: d, eaten_at, name, serves: r.serves, source, photo_path, ingredients, ...(ai_guess && { ai_guess }), ...times };
}

/** One of the user's own foods in the local shape, or null when unusable (as mealFromRemote). */
export function userFoodFromRemote(r: Row): UserFoodRow | null {
  const id = uuidOf(r.id);
  const kind = oneOf(FOOD_KINDS, r.kind);
  const name = foodText(r.name, MAX_FOOD_NAME);
  const times = cleanTimes(r);
  if (!id || !kind || !name || !times) return null;

  const serves = r.serves ?? null;
  if (serves !== null && !amountOk(serves, MAX_SERVES)) return null;
  const ingredients = r.ingredients == null ? null : cleanIngredients(r.ingredients);
  const per100 = r.per100 == null ? null : cleanNutrients(r.per100);
  // Either its ingredients or its own values, and a dish always has ingredients and serves.
  if ((r.ingredients != null && !ingredients) || (r.per100 != null && !per100) || !ingredients === !per100) return null;
  if (kind === "dish" && (!ingredients || serves === null)) return null;

  let units: UserFoodRow["units"] = null;
  if (r.units != null) {
    if (!isRow(r.units)) return null;
    const list = cleanAll(Object.entries(r.units), MAX_UNITS, (e) => {
      const [unit, grams] = e as [string, unknown];
      const key = foodText(unit, MAX_UNIT_NAME);
      return key && amountOk(grams, MAX_GRAMS) ? ([key, grams] as const) : null;
    });
    if (!list) return null;
    if (list.length) units = Object.fromEntries(list);
  }
  return { id, kind, name, serves, ingredients, per100, units, ...times };
}

function cleanSupplement(v: unknown): Supplement | null {
  if (!isRow(v)) return null;
  const id = uuidOf(v.id);
  const name = foodText(v.name, MAX_FOOD_NAME);
  const nutrients = cleanNutrients(v.nutrients);
  return id && name && nutrients ? { id, name, on: v.on !== false, nutrients } : null;
}

/** A supplement's days, or null when unusable. */
function cleanSupplementPeriod(v: unknown): SupplementPeriod | null {
  const s = cleanSupplement(v);
  if (!s) return null;
  const r = v as Row;
  const from = date(r.from);
  const until = r.until == null ? null : date(r.until);
  return from && (r.until == null || until) ? { id: s.id, name: s.name, nutrients: s.nutrients, from, until } : null;
}

/** The food settings in the local shape, or null when unusable. */
export function foodSettingsFromRemote(r: Row): FoodSettingsRow | null {
  const updated_at = isoTime(r.updated_at);
  const activity = r.activity == null ? null : oneOf(ACTIVITIES, r.activity);
  const kcal_goal = r.kcal_goal ?? null;
  const protein_goal = r.protein_goal ?? null;
  const diet = oneOf(DIETS, r.diet);
  const supplements = cleanAll(r.supplements, MAX_SUPPLEMENTS, cleanSupplement);
  const supplement_log = cleanAll(r.supplement_log ?? [], MAX_SUPPLEMENT_PERIODS, cleanSupplementPeriod);
  const never = cleanAll(r.never_suggest, MAX_NEVER_SUGGEST, (x) => foodText(x, MAX_NEVER_SUGGEST_NAME));
  if (!updated_at || (r.activity != null && !activity) || !diet || !supplements || !supplement_log || !never || !Array.isArray(r.tracked)) return null;
  if ((kcal_goal !== null && !amountOk(kcal_goal, 20_000)) || (protein_goal !== null && !amountOk(protein_goal, 1000))) return null;
  const picked = r.tracked as unknown[];
  const tracked = VITAMINS_AND_MINERALS.filter((k) => picked.includes(k));
  return { id: SETTINGS_ID, activity, kcal_goal, protein_goal, tracked, supplements, supplement_log, diet, never_suggest: [...new Set(never)], updated_at };
}

// ---------- Progress photos ----------

export const PHOTO_BUCKET = "progress-photos";
/** Photos of logged meals (0014), at the same kind of path with the meal's id. */
export const MEAL_PHOTO_BUCKET = "meal-photos";

/** Storage object path. The first folder must be the user id (storage RLS in 0001 and 0014). */
export function photoPath(uid: string, photoId: string): string {
  return `${uid}/${photoId}.jpg`;
}

/** True when `path` is inside the user's own folder and has no traversal. */
export function isOwnPhotoPath(uid: string, path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith(`${uid}/`) &&
    !path.includes("..") &&
    !path.includes("\\") &&
    path.length <= 300 &&
    path.length > uid.length + 1 &&
    path.indexOf("/", uid.length + 1) === -1
  );
}

/**
 * Change signature for a local photo: a replaced Finish-screen photo keeps its
 * id, so the signature (not the id) decides whether it must be uploaded again.
 */
export function photoSignature(p: { taken_at: string; pose: string | null; blob: { size: number; type?: string }; workout_id?: string | null }): string {
  return [p.taken_at, p.pose ?? "", p.blob.size, p.blob.type ?? "", p.workout_id ?? ""].join("|");
}

export type RemotePhotoRow = {
  id: string;
  taken_at: string;
  pose: "front" | "side" | "back" | null;
  storage_path: string;
  workout_id: string | null;
};

const POSES = ["front", "side", "back"] as const;

/** Server progress_photos row, validated, or null. */
export function remotePhotoFromRow(uid: string, r: Row): RemotePhotoRow | null {
  const id = str(r.id);
  const taken_at = str(r.taken_at);
  if (!id || !taken_at || Number.isNaN(Date.parse(taken_at))) return null;
  if (!isOwnPhotoPath(uid, r.storage_path)) return null;
  return {
    id,
    taken_at,
    pose: (POSES as readonly unknown[]).includes(r.pose) ? (r.pose as RemotePhotoRow["pose"]) : null,
    storage_path: r.storage_path,
    workout_id: str(r.workout_id),
  };
}

// ---------- Outbox error handling ----------

export type SyncErrorKind = "retry" | "permanent";

/**
 * How flush treats a failed request. Permanent: Postgres integrity (23xxx,
 * e.g. 23503 foreign key) and data (22xxx) errors, unknown column (42703) and
 * PostgREST "column not in schema cache" (PGRST204): re-sending the same row
 * can never succeed. Everything else (network, 5xx, 401/403, rate limits,
 * unknown) is retried later and keeps the queue order.
 */
export function classifySyncError(error: { code?: unknown; message?: unknown } | null | undefined): SyncErrorKind {
  const code = typeof error?.code === "string" ? error.code : "";
  if (/^2[23][0-9A-Z]{3}$/.test(code)) return "permanent";
  if (code === "42703" || code === "PGRST204") return "permanent";
  return "retry";
}

/**
 * True for errors that carry a code but come from a server that is briefly
 * unwell (HTTP 5xx, Postgres connection 08xxx, insufficient resources 53xxx,
 * operator intervention 57xxx such as a statement timeout, system errors 58xxx,
 * serialization failure / deadlock, PostgREST connection errors PGRST000-003).
 * flush retries these without limit, like network errors, instead of counting
 * them towards MAX_CODED_RETRIES and dead-lettering a valid row.
 */
export function isTransientServerError(error: { code?: unknown } | null | undefined, status?: number): boolean {
  if (typeof status === "number" && status >= 500) return true;
  const code = typeof error?.code === "string" ? error.code : "";
  if (/^(08|53|57|58)[0-9A-Z]{3}$/.test(code)) return true;
  if (code === "40001" || code === "40P01") return true;
  return /^PGRST00[0-3]$/.test(code);
}

type QueueItem = { seq?: number; table: SyncTable; op: "upsert" | "delete"; row: Row };

/**
 * Dead letters made obsolete by newer queue items (BLK-04):
 * - any newer upsert or delete of the same table and row id (the newer write wins);
 * - children of a deleted parent: a deleted workout's exercises, the sets of a
 *   deleted workout exercise, a deleted routine's exercises, and personal
 *   records of a deleted set.
 * `known` adds local child ids gathered before the local rows were removed
 * (a workout's exercises and sets that synced fine but have dead-lettered sets
 * or records). Pure; returns the obsolete letters.
 */
export function obsoleteDeadLetters<T extends QueueItem>(
  letters: readonly T[],
  newer: readonly QueueItem[],
  known: { workoutExerciseIds?: Iterable<string>; setIds?: Iterable<string> } = {},
): Set<T> {
  // Corrupt entries (no row, no table) are tolerated: they never match and never throw.
  const field = (x: unknown, f: string): string | null => {
    const row = x && typeof x === "object" ? (x as { row?: unknown }).row : null;
    const v = row && typeof row === "object" ? (row as Row)[f] : undefined;
    return typeof v === "string" || typeof v === "number" ? String(v) : null;
  };
  const tableOf = (x: unknown) => (x && typeof x === "object" ? (x as { table?: unknown }).table : undefined);
  // A rename, picture or Catch up week row is identified by its key (exercise id or week), not an id field.
  const rowId = (x: unknown) => (isPerExercise(tableOf(x)) ? field(x, perKeyColumn(tableOf(x))) : field(x, "id"));
  const items = newer.filter((i) => i && typeof i === "object");
  const valid = letters.filter((d) => d && typeof d === "object");
  const key = (table: unknown, id: string) => `${String(table)}\u0000${id}`;
  const same = new Set<string>();
  for (const i of items) {
    const id = rowId(i);
    if (id !== null) same.add(key(i.table, id));
  }
  const deleted = (table: SyncTable) => {
    const s = new Set<string>();
    for (const i of items) if (i.op === "delete" && i.table === table && field(i, "id") !== null) s.add(field(i, "id")!);
    return s;
  };
  const has = (s: Set<string>, v: string | null) => v !== null && s.has(v);
  const delW = deleted("workouts");
  const delR = deleted("routines");
  const delWE = new Set<string>([...deleted("workout_exercises"), ...[...(known.workoutExerciseIds ?? [])].map(String)]);
  for (const d of valid) if (tableOf(d) === "workout_exercises" && has(delW, field(d, "workout_id")) && field(d, "id") !== null) delWE.add(field(d, "id")!);
  const delS = new Set<string>([...deleted("sets"), ...[...(known.setIds ?? [])].map(String)]);
  for (const d of valid) if (tableOf(d) === "sets" && has(delWE, field(d, "workout_exercise_id")) && field(d, "id") !== null) delS.add(field(d, "id")!);

  const out = new Set<T>();
  for (const d of valid) {
    const t = tableOf(d);
    const id = rowId(d);
    const gone =
      (id !== null && same.has(key(t, id))) ||
      (t === "workout_exercises" && (has(delW, field(d, "workout_id")) || has(delWE, id))) ||
      (t === "sets" && has(delS, id)) ||
      (t === "routine_exercises" && has(delR, field(d, "routine_id"))) ||
      (t === "personal_records" && has(delS, field(d, "set_id")));
    if (gone) out.add(d);
  }
  return out;
}

/**
 * Queued items that depend on `parent` (an upsert that failed for good):
 * a workout's exercises and their sets, a workout exercise's sets, a
 * routine's exercises. Sending them would only fail on the missing parent.
 */
export function outboxChildren<T extends QueueItem>(parent: QueueItem, queue: readonly T[]): T[] {
  if (parent.op !== "upsert") return [];
  const id = parent.row.id;
  if (parent.table === "workouts") {
    const wes = queue.filter((i) => i.table === "workout_exercises" && i.row.workout_id === id);
    const weIds = new Set(wes.map((i) => i.row.id));
    return [...wes, ...queue.filter((i) => i.table === "sets" && weIds.has(i.row.workout_exercise_id))];
  }
  if (parent.table === "workout_exercises") return queue.filter((i) => i.table === "sets" && i.row.workout_exercise_id === id);
  if (parent.table === "routines") return queue.filter((i) => i.table === "routine_exercises" && i.row.routine_id === id);
  return [];
}
