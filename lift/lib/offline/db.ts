// Local-first store (IndexedDB via Dexie). All workout writes land here first,
// then the outbox pushes them to Supabase when online (see sync.ts).
import Dexie, { type Table, type Transaction } from "dexie";
import { LEGACY_RENAME_TIME, legacyNextTargets, legacyRenames } from "./remote";
import { markCustomCardio, resetCustomCardio } from "../cardio";
import type { Nutrients, VitaminOrMineral } from "../food/types";
import type { Suggestion } from "../overload";

export type WorkoutRow = {
  id: string;
  started_at: string;
  ended_at: string | null;
  notes: string | null;
  routine_id: string | null;
};

export type WorkoutExerciseRow = {
  id: string;
  workout_id: string;
  exercise_id: string;
  position: number;
};

export type SetRow = {
  id: string;
  workout_exercise_id: string;
  set_no: number;
  reps: number;
  weight: number;
  is_warmup: boolean;
  rir: number | null;
  completed_at: string;
  /**
   * Cardio (lib/cardio.ts): time in seconds and distance in km, migration 0008.
   * Unindexed, so no schema version bump. Only cardio sets carry them (reps and
   * weight are 0 there); strength sets leave both keys out, so their upload
   * never names the columns. null = not logged.
   */
  duration_sec?: number | null;
  distance_km?: number | null;
};

export type SyncTable =
  | "workouts"
  | "workout_exercises"
  | "sets"
  | "personal_records"
  | "measurements"
  | "exercises"
  | "routines"
  | "routine_exercises"
  | "planned_days"
  | "exercise_renames"
  | "exercise_media"
  | "catch_up_weeks"
  | "next_targets"
  | "meals"
  | "foods"
  | "food_settings";

/**
 * The user's own name for an exercise (catalogue or custom), one row per
 * exercise id. `name` null means reset to the original name: the row is kept
 * so the reset syncs and an older rename from another device cannot return.
 * `updated_at` is when the change was made; the later change wins (sync.ts).
 */
export type ExerciseRenameRow = { exercise_id: string; name: string | null; updated_at: string };

/**
 * The user's own picture and video link for an exercise (catalogue or custom),
 * one row per exercise id (lib/exerciseMedia.ts). `photo` is a small image data
 * URL shrunk on the device; `thumbnail_url` is the cover fetched for the video
 * link (https or a small data URL). The photo wins over the cover. All three
 * null means removed: the row is kept so the removal syncs, as with renames.
 * `updated_at` is when the change was made; the later change wins (sync.ts).
 */
export type ExerciseMediaRow = {
  exercise_id: string;
  photo: string | null;
  thumbnail_url: string | null;
  video_url: string | null;
  updated_at: string;
};

/**
 * One exercise Catch up added to a day's routine copy, as written into the copy.
 * `plus`: extra sets on an exercise the original routine had, so they go when the
 * user removes that exercise from the original.
 */
export type CatchUpExtra = { exercise_id: string; target_sets: number; target_reps: string; plus?: boolean };

/**
 * What Catch up added on one day: the routine planned there now and the sets it added in all.
 * For a copy of the user's own routine ("+ catch up") also the routine it was copied from
 * (`base_id`), that routine as it was when copied (`base_sig`, routineSig in lib/catchUpWeek.ts),
 * the copy as Catch up wrote it (`copy_sig`: a copy the user changed since is never rebuilt)
 * and the exercises added (`extra`), so the copy can be rebuilt when the original is edited
 * and removed once the week is over. Older records have only routine_id and sets.
 */
export type CatchUpAddedDay = { routine_id: string; sets: number; base_id?: string; base_sig?: string; copy_sig?: string; extra?: CatchUpExtra[] };

/** One week's Catch up plan as saved (lib/catchUpWeek.ts). */
export type CatchUpWeekData = {
  /** The suggestions, saved at the first add or swap so they stay put. null: not saved yet. */
  plan: { trainingDays: string[]; additions: CatchUpPlanItem[]; unmet?: { muscle: string; sets: number }[] } | null;
  /** "date|original exercise id" -> the exercise picked instead (lib/catchUpSwaps.ts). */
  swaps: Record<string, string>;
  /** Day key -> what Catch up added there. */
  added: Record<string, CatchUpAddedDay>;
  /** Keys of the plan parts already added (addParts in lib/catchUpSwaps.ts). */
  done: string[];
};

/** A saved suggestion: the same fields as CatchUpAddition in lib/catchUp.ts. */
export type CatchUpPlanItem = { exercise_id: string; muscle: string; date: string; sets: number; reason: string; in_routine: boolean; also: string[] };

/**
 * One row per week (`week` = the week's first day, YYYY-MM-DD), synced like
 * renames: `updated_at` is when it last changed and the later change wins.
 */
export type CatchUpWeekRow = { week: string; data: CatchUpWeekData; updated_at: string };

/**
 * The start of a lift's next workout, set with Use on a summary's Stalled lifts
 * (lib/nextTarget.ts), one row per exercise id. `target` null means cleared (Undo,
 * or a workout logged the lift): the row is kept so the clear syncs, as with
 * renames. `updated_at` is when it last changed; the later change wins (sync.ts).
 */
export type NextTargetRow = { exercise_id: string; target: (Suggestion & { set_at: string }) | null; updated_at: string };

/**
 * One food in a meal or a dish, as it was logged. `per100` is a copy of the food's
 * values per 100 g, so a later food database never changes it (a nutrient that was
 * not listed is absent, never zero). `rough`: the amount is a guess.
 */
export type MealIngredient = {
  /** "afcd:..." or "usda:..." (lib/food/types.ts), or the id of one of the user's own foods. */
  food_id: string;
  name: string;
  grams: number;
  /** What the user chose: "g", "oz" or a household measure, and how many. */
  unit: string;
  amount: number;
  rough: boolean;
  per100: Nutrients;
  /** Set from Edit ingredient; grams and amount above already count every serve. Left out means one. */
  serves?: number;
};

/** How a meal was logged: from the food database, a saved food, typed in by hand, a sentence, a photo or a barcode. */
export type MealSource = "search" | "saved" | "manual" | "text" | "photo" | "barcode";

/** What the AI answered for a meal before the user changed anything. `missing`: foods that matched nothing. */
export type AiGuess = { ingredients: MealIngredient[]; missing: { name: string; grams: number }[] };

/**
 * A logged meal (lib/food/log.ts). `deleted_at` set means deleted: the row is kept so
 * the delete syncs and an older copy cannot return. `updated_at` is when it last
 * changed; the later change wins (sync.ts). The same goes for UserFoodRow.
 */
export type MealRow = {
  id: string;
  /** Local date it counts for, YYYY-MM-DD */
  date: string;
  eaten_at: string;
  name: string;
  /** The ingredients are one serve; this is how many were eaten. */
  serves: number;
  source: MealSource;
  /** Storage path of its photo, or null. */
  photo_path: string | null;
  ingredients: MealIngredient[];
  /** Left out when the meal was not logged from a photo or by words, or before this was kept. Edits never change it. */
  ai_guess?: AiGuess;
  updated_at: string;
  deleted_at: string | null;
};

/**
 * One of the user's own foods. It has either `ingredients` (a home-cooked dish, or a
 * saved food or meal) or its own values `per100`, never both.
 */
export type UserFoodRow = {
  id: string;
  kind: "manual" | "saved" | "dish";
  name: string;
  /** How many serves the ingredients make. Always set on a dish. */
  serves: number | null;
  ingredients: MealIngredient[] | null;
  per100: Nutrients | null;
  /** Grams in one of a household measure, e.g. { cup: 158 }. */
  units: Record<string, number> | null;
  updated_at: string;
  deleted_at: string | null;
};

export type ActivityLevel = "sedentary" | "light" | "moderate" | "very_active";
export type Diet = "anything" | "vegetarian" | "vegan" | "pescatarian";
/** A supplement counted every day while it is switched on, with what one day's dose holds. */
export type Supplement = { id: string; name: string; on: boolean; nutrients: Nutrients };

/**
 * A supplement that was on from day `from` until day `until` (the first day it no
 * longer counts, null while it is still on), with its name and dose at the time.
 */
export type SupplementPeriod = { id: string; name: string; nutrients: Nutrients; from: string; until: string | null };

/** The food settings: one row, under FOOD_SETTINGS_ID. Synced as a whole, the later change wins. */
export type FoodSettingsRow = {
  id: typeof FOOD_SETTINGS_ID;
  /** null: not asked yet. */
  activity: ActivityLevel | null;
  /** The user's own daily goals. null: worked out by the app. */
  kcal_goal: number | null;
  protein_goal: number | null;
  tracked: VitaminOrMineral[];
  /** The user's list as it is now. */
  supplements: Supplement[];
  /** What counted on which days (supplementsOn in lib/food/log.ts): a change never alters past days. */
  supplement_log: SupplementPeriod[];
  diet: Diet;
  /** Foods never to suggest. They can still be logged. */
  never_suggest: string[];
  updated_at: string;
};

export type SkipReason = "busy" | "tired" | "sore" | "sick" | "injury" | "travel" | "rest" | "other";

export type PlannedDayRow = {
  id: string;
  /** Local date, YYYY-MM-DD */
  date: string;
  routine_id: string | null;
  status: "planned" | "done" | "skipped" | "moved";
  workout_id: string | null;
  skip_reason: SkipReason | null;
  skip_note: string | null;
  /** The day this one was moved to / came from. */
  moved_to: string | null;
  moved_from: string | null;
  /**
   * This day's own reminder time, "HH:MM". Absent uses the weekday or default time (Profile > Reminders).
   * null means a time was cleared and the server copy must be cleared too (it is sent as null).
   */
  reminder_time?: string | null;
  created_at: string;
  /**
   * Set on a move's destination when that date was already a routine-less gym
   * day (a mark) before the move, so undoing the move restores the mark
   * instead of deleting the row. Absent on older rows.
   */
  was_marked?: boolean;
};

export type RoutineRow = {
  id: string;
  name: string;
  day_label: string | null;
  source: "manual" | "ai" | "social";
  kind: "routine" | "mini";
  source_url: string | null;
  platform: "tiktok" | "instagram" | "youtube" | null;
  thumbnail_url: string | null;
  creator: string | null;
  notes: string | null;
  created_at: string;
  /**
   * The split day (SplitDay.id) this routine belongs to, or null/absent for none.
   * Unindexed extra field, so no schema version bump. A link to a day that is no
   * longer in the split counts as unassigned.
   */
  split_day_id?: string | null;
};

export type RoutineExerciseRow = {
  id: string;
  routine_id: string;
  exercise_id: string;
  position: number;
  target_sets: number;
  /** "8-12", "10", or "45s" for timed work */
  target_reps: string;
};

export type OutboxItem = {
  seq?: number;
  table: SyncTable;
  op: "upsert" | "delete";
  row: Record<string, unknown>;
  created_at: string;
  /** How many times this item was already dead-lettered and re-sent (sync.ts retryDeadLetters). */
  retries?: number;
};

export type MeasurementRow = { id: string; type: string; value: number; date: string };

/** Progress photo kept on-device (uploaded to private storage in a later phase). */
export type PhotoRow = { id: string; taken_at: string; pose: "front" | "side" | "back" | null; blob: Blob };

/** A user-made exercise (e.g. from an import or a saved video). Same shape as a catalogue exercise. */
export type CustomExerciseRow = {
  id: string;
  name: string;
  muscle_groups: string[];
  secondary_groups: string[];
  equipment: string;
  category: string;
  mechanic: string | null;
  force: string | null;
  level: string;
  instructions: string[];
  image_urls: string[];
  tiktok_url: string;
  video_url?: string;
  custom: true;
};

/** In-progress workout, persisted so a crash / app close doesn't lose it. */
export type ActiveSet = {
  id: string;
  reps: number | "";
  weight: number | "";
  is_warmup: boolean;
  rir: number | null;
  done: boolean;
  pr?: string[];
  /** Cardio card: time in seconds and distance in km ("" = empty). */
  duration_sec?: number | "";
  distance_km?: number | "";
  /**
   * Cardio stopwatch running on this set: the epoch ms at which it would have
   * read 0:00 (start time minus any time already on the set). Timestamp-based,
   * so it stays right after a reload, a locked phone or leaving the screen.
   * At most one set in the workout has it.
   */
  timer_from?: number;
};
export type ActiveExercise = { id: string; exercise_id: string; sets: ActiveSet[]; rest_sec?: number; target_reps?: string };
export type ActiveWorkout = {
  key: "active";
  id: string;
  started_at: string;
  routine_id: string | null;
  name: string | null;
  exercises: ActiveExercise[];
  /** Catch-up additions already put into this workout ("date|exercise id"), so a repeat tap adds nothing. Local only. */
  added_keys?: string[];
  /** The sets each added_keys entry put in: once all of them are removed, it can be added again. Local only. */
  added_sets?: Record<string, string[]>;
};

/** meta key that held the renames map before db version 6 (still found in older backups). */
export const LEGACY_RENAMES_KEY = "renames";
/** meta key that held the next workout targets before db version 9 ({ [exerciseId]: target }). */
export const LEGACY_NEXT_TARGETS_KEY = "next_targets";

/** The photo of a meal, by the meal's id. Uploaded by mealPhotoSync.ts, which then sets the meal's photo_path. */
export type MealPhotoRow = { id: string; blob: Blob };

/** The key of the one food_settings row. */
export const FOOD_SETTINGS_ID = "food";

class LiftDB extends Dexie {
  workouts!: Table<WorkoutRow, string>;
  workout_exercises!: Table<WorkoutExerciseRow, string>;
  sets!: Table<SetRow, string>;
  outbox!: Table<OutboxItem, number>;
  active!: Table<ActiveWorkout, string>;
  meta!: Table<{ key: string; value: unknown }, string>;
  measurements!: Table<MeasurementRow, string>;
  photos!: Table<PhotoRow, string>;
  custom_exercises!: Table<CustomExerciseRow, string>;
  routines!: Table<RoutineRow, string>;
  routine_exercises!: Table<RoutineExerciseRow, string>;
  planned_days!: Table<PlannedDayRow, string>;
  exercise_renames!: Table<ExerciseRenameRow, string>;
  exercise_media!: Table<ExerciseMediaRow, string>;
  catch_up_weeks!: Table<CatchUpWeekRow, string>;
  next_targets!: Table<NextTargetRow, string>;
  meals!: Table<MealRow, string>;
  foods!: Table<UserFoodRow, string>;
  food_settings!: Table<FoodSettingsRow, string>;
  meal_photos!: Table<MealPhotoRow, string>;

  constructor() {
    super("lift");
    this.version(1).stores({
      workouts: "id, started_at",
      workout_exercises: "id, workout_id, exercise_id",
      sets: "id, workout_exercise_id",
      outbox: "++seq",
      active: "key",
      meta: "key",
    });
    this.version(2).stores({
      measurements: "id, type, date, [type+date]",
      photos: "id, taken_at",
    });
    this.version(3).stores({
      custom_exercises: "id, name",
    });
    this.version(4).stores({
      routines: "id, created_at",
      routine_exercises: "id, routine_id",
    });
    this.version(5).stores({
      planned_days: "id, &date",
    });
    // Renames move out of meta ("renames": id -> name) into their own synced
    // table. In the same upgrade transaction as the meta key's removal, each one
    // is copied and queued for upload, so it reaches the server whenever an
    // account syncs this device (now or after a later sign-in). Their change
    // time is the oldest possible, so a real change made on any device since
    // (a reset included) always wins over them.
    this.version(6)
      .stores({
        exercise_renames: "exercise_id",
      })
      .upgrade(async (tx) => {
        const rows = legacyRenames((await tx.table("meta").get(LEGACY_RENAMES_KEY))?.value, LEGACY_RENAME_TIME);
        if (rows.length) {
          await tx.table("exercise_renames").bulkPut(rows);
          const at = new Date().toISOString();
          await tx.table("outbox").bulkAdd(rows.map((row) => ({ table: "exercise_renames", op: "upsert", row: { ...row }, created_at: at })));
        }
        await tx.table("meta").delete(LEGACY_RENAMES_KEY);
      });
    // The user's own exercise pictures and video links (synced, like renames).
    this.version(7).stores({
      exercise_media: "exercise_id",
    });
    // The week's Catch up plan (synced, later change wins). The old browser-only
    // copies (swaps in localStorage, meta "catchUpAdded") move in at app start
    // (moveLegacyCatchUp in lib/catchUpWeek.ts: the week key needs the settings).
    this.version(8).stores({
      catch_up_weeks: "week",
    });
    // Next workout targets move out of meta into their own synced table, the
    // same way renames did in version 6: copied and queued for upload in the
    // upgrade transaction that removes the meta key. Each keeps the time Use was
    // tapped as its change time.
    this.version(9)
      .stores({
        next_targets: "exercise_id",
      })
      .upgrade(async (tx) => {
        const rows = legacyNextTargets((await tx.table("meta").get(LEGACY_NEXT_TARGETS_KEY))?.value);
        if (rows.length) {
          await tx.table("next_targets").bulkPut(rows);
          const at = new Date().toISOString();
          await tx.table("outbox").bulkAdd(rows.map((row) => ({ table: "next_targets", op: "upsert", row: { ...row }, created_at: at })));
        }
        await tx.table("meta").delete(LEGACY_NEXT_TARGETS_KEY);
      });
    // The food log (synced, later change wins, deletes are marked).
    this.version(10).stores({
      meals: "id, date",
      foods: "id",
      food_settings: "id",
    });
    // Photos of logged meals.
    this.version(11).stores({
      meal_photos: "id",
    });
  }
}

export const db = new LiftDB();

// Keep lib/cardio.ts's list of the user's own cardio exercises in step with this
// table. It is read every time the database opens, before any other query runs
// (a failed read never stops the open). A write in this tab applies as soon as
// its outermost transaction commits, so it is right once the write resolves.
// Any change Dexie reports, from this tab or another one (and clear()), reads
// the table again, so the list ends up matching it whatever the order of writes.
const cardioIdsOf = (rows: CustomExerciseRow[]) => rows.filter((r) => r.category === "cardio").map((r) => r.id);

db.on(
  "ready",
  (vip) =>
    vip
      .table<CustomExerciseRow, string>("custom_exercises")
      .toArray()
      .then((rows) => resetCustomCardio(cardioIdsOf(rows)))
      .catch(() => undefined),
  true,
);

// Per outermost transaction: each id's cardio flag after its last write there,
// applied once when that transaction commits (never when it aborts).
const pending = new WeakMap<Transaction, Map<string, boolean>>();
const onCommit = (tx: Transaction, id: string, cardio: boolean) => {
  let root = tx;
  while (root.parent) root = root.parent;
  let flags = pending.get(root);
  if (!flags) {
    const fresh = new Map<string, boolean>();
    pending.set(root, (flags = fresh));
    root.on("complete", () => fresh.forEach((c, key) => markCustomCardio(key, c)));
  }
  flags.set(id, cardio);
};
db.custom_exercises.hook("creating", (id, row, tx) => {
  onCommit(tx, row.id, row.category === "cardio");
});
db.custom_exercises.hook("updating", (mods, id, row, tx) => {
  const category = "category" in mods ? (mods as Partial<CustomExerciseRow>).category : row.category;
  onCommit(tx, id, category === "cardio");
});
db.custom_exercises.hook("deleting", (id, row, tx) => {
  onCommit(tx, id, false);
});

Dexie.on("storagemutated", (parts) => {
  const prefix = `idb://${db.name}/custom_exercises/`;
  if (!db.isOpen() || !Object.keys(parts).some((k) => k.startsWith(prefix))) return;
  Dexie.ignoreTransaction(() => db.custom_exercises.toArray())
    .then((rows) => resetCustomCardio(cardioIdsOf(rows)))
    .catch(() => undefined);
});

/** crypto.randomUUID only exists on https/localhost; fall back for testing over LAN http. */
export const uuid = (): string =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
        (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16),
      );
