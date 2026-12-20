// Rule-based weekly catch-up plan: which exercises to add on which training day.
// Pure logic (no I/O). It uses only days the user trains, capped by their sessions
// per week, and prefers exercises already in their routines or history.
import type { PlannedDayRow } from "./offline/db";
import type { Exercise } from "./exercises";
import { SMALL_MUSCLES, type Equipment, type MuscleGroup } from "./muscles";
import { creditSets } from "./muscleCredit";
import { suggestForMuscle } from "./suggest";
import { isCardio } from "./cardio";
import { addDays, startOfWeek } from "./stats";

/** At most this many exercises on one day, counting those already in the day's routine. Extra sets on an exercise already there are always fine. */
export const MAX_PER_DAY = 6;
/** Most sets one addition carries. */
export const MAX_SETS = 6;
/** A day with this many sets (its routine plus what the plan adds) takes no more. Tunable. */
export const MAX_SETS_PER_DAY = 24;
/** Most sets the plan adds on a day that has a routine, not counting the routine's own sets. */
export const MAX_ADDED_SETS_PER_DAY = 6;
/** Most sets the plan adds on a day with no routine of the user's (or only a Catch up routine from an earlier add), where the added sets are the whole session. */
export const MAX_ADDED_SETS_FREE_DAY = 12;
/** Most sets one exercise carries on a day: its routine target plus what the plan adds. */
export const MAX_CATCH_UP_SETS_PER_EXERCISE = 8;
/** Workouts this recent count double when ranking history. */
const RECENT_WEEKS = 8;
/** The plan only places sets for this many behind muscles; the rest show as no room this week. */
export const TOP_MUSCLES = 3;
/** Sets per addition before a muscle's remaining sets are split across days. */
const SETS_PER_PIECE = 3;

export type CatchUpAddition = {
  exercise_id: string;
  muscle: MuscleGroup;
  date: string;
  sets: number;
  reason: string;
  /** The exercise is already in that day's routine, so these are extra sets on it. */
  in_routine: boolean;
  /** Other behind muscles these sets also count toward (primary muscles of the exercise). */
  also: MuscleGroup[];
};

export type CatchUpInput = {
  /** Muscles under target. */
  behind: { muscle: MuscleGroup; remaining: number }[];
  /** Focus muscles: picked first. Then big muscles furthest behind, then small ones (SMALL_MUSCLES), up to TOP_MUSCLES in all. */
  focus?: MuscleGroup[];
  /** Today and the rest of the week as YYYY-MM-DD, in order. */
  days: string[];
  /**
   * A day that takes no new additions (today, late in the evening). If it is planned it still counts
   * as before: a session, what its routine covers, and recovery spacing. A free one is not picked.
   */
  closed?: string;
  /** This week's planned_days rows. */
  planned: PlannedDayRow[];
  /** Sessions per week in the user's goals, and sessions already done this week. */
  sessionsPerWeek: number;
  sessionsDone: number;
  /** routine id -> its exercises. */
  routines: Map<string, { name: string; exercises: { exercise_id: string; target_sets: number }[] }>;
  catalogue: Exercise[];
  /** Exercise id -> times logged, from workout history. */
  history: Map<string, number>;
  /** Starred exercises plus those in routines (see preferredIds). */
  favorites: string[];
  dislikedIds?: string[];
  /** Equipment the user has; empty or missing means no restriction. */
  equipment?: Equipment[];
  /** Day key (YYYY-MM-DD) -> exercise ids logged that day this week, planned or not. A day with a workout is already used. */
  logged?: Map<string, string[]>;
  /** Day key -> sets Catch up already added there (usedByDay). They count against MAX_ADDED_SETS_PER_DAY, and such a day gets no 7th exercise. */
  used?: Map<string, number>;
  /** Muscles Catch up already added sets for this week, still planned (addedMuscles). They take their TOP_MUSCLES places first. */
  added?: MuscleGroup[];
};

export type CatchUpPlan = {
  /** The days the plan uses, in order. */
  trainingDays: string[];
  additions: CatchUpAddition[];
  /** Sets not planned: muscles outside the top ones, no usable exercise, or every day full. */
  unmet: { muscle: MuscleGroup; sets: number }[];
  /** Sets per muscle that the routines already planned on the training days cover, so they are not added again. */
  covered: { muscle: MuscleGroup; sets: number }[];
  /** True when no day is left to plan on (see sessionsReached for why). */
  noSessionsLeft: boolean;
  /** True when the user has already done their sessions per week. */
  sessionsReached: boolean;
};

/** Names of the routines the catch-up plan creates, so they can be told apart from the user's own. */
export const CATCH_UP_NAME = "Catch up";
export const CATCH_UP_SUFFIX = " + catch up";
export const isCatchUpRoutine = (name: string) => name === CATCH_UP_NAME || name.endsWith(CATCH_UP_SUFFIX);

/** meta key that held the CatchUpAdded record before db version 8; now it is kept with the week (lib/catchUpWeek.ts). */
export const CATCH_UP_ADDED_KEY = "catchUpAdded";

/** Day key -> the routine Catch up planned there and how many sets it added in all. */
export type CatchUpAdded = Record<string, { routine_id: string; sets: number }>;

/**
 * Sets Catch up already added on each day that still count: those of a day whose recorded routine is
 * still planned there (re-planning or clearing the day frees them), plus any `live` counts given.
 */
export function usedByDay(record: CatchUpAdded, planned: PlannedDayRow[], live: Map<string, number> = new Map()): Map<string, number> {
  const out = new Map(live);
  for (const [date, r] of Object.entries(record)) {
    if (planned.some((p) => p.date === date && p.status === "planned" && p.routine_id === r.routine_id)) out.set(date, (out.get(date) ?? 0) + r.sets);
  }
  return out;
}

/**
 * Exercise ids by how many workouts they appear in. A workout in the last RECENT_WEEKS weeks counts 2,
 * an older one (or one with no started_at) counts 1, so recent habits rank first.
 */
export function historyCounts(workouts: { started_at?: string; exercises: { exercise_id: string }[] }[], now = new Date()): Map<string, number> {
  const since = now.getTime() - RECENT_WEEKS * 7 * 86_400_000;
  const out = new Map<string, number>();
  for (const w of workouts) {
    const t = w.started_at ? Date.parse(w.started_at) : NaN;
    const weight = t >= since && t <= now.getTime() ? 2 : 1;
    for (const id of new Set(w.exercises.map((e) => e.exercise_id))) out.set(id, (out.get(id) ?? 0) + weight);
  }
  return out;
}

/** Number of days this week (from weekStart) with at least one workout. */
export function sessionsThisWeek(workouts: { started_at: string }[], weekStart: 0 | 1, now = new Date()): number {
  const from = startOfWeek(now, weekStart);
  const to = addDays(from, 7);
  const days = new Set<string>();
  for (const w of workouts) {
    const d = new Date(w.started_at);
    if (d >= from && d < to) days.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
  }
  return days.size;
}

/** Exercise ids logged on each local day (YYYY-MM-DD) this week (from weekStart). */
export function loggedByDay(
  workouts: { started_at: string; exercises: { exercise_id: string }[] }[],
  weekStart: 0 | 1,
  now = new Date(),
): Map<string, string[]> {
  const from = startOfWeek(now, weekStart);
  const to = addDays(from, 7);
  const out = new Map<string, string[]>();
  for (const w of workouts) {
    const d = new Date(w.started_at);
    if (d < from || d >= to) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    out.set(key, [...(out.get(key) ?? []), ...w.exercises.map((e) => e.exercise_id)]);
  }
  return out;
}

const dayNumber = (key: string) => Math.round(Date.parse(`${key}T00:00:00Z`) / 86_400_000);
const shiftDay = (key: string, n: number) => new Date((dayNumber(key) + n) * 86_400_000).toISOString().slice(0, 10);

/**
 * The days to plan on: every planned day left this week (the user chose them),
 * then free days, spread as far from the others as possible, until the sessions
 * left are reached. Done, skipped and moved days, and days with a workout already
 * logged, are never used. A `closed` day is never picked as a free day.
 */
export function pickTrainingDays(days: string[], planned: PlannedDayRow[], sessionsLeft: number, trained: Set<string> = new Set(), closed?: string): string[] {
  const row = new Map(planned.map((p) => [p.date, p]));
  const chosen = days.filter((d) => row.get(d)?.status === "planned" && !trained.has(d));
  const free = days.filter((d) => !row.has(d) && !trained.has(d) && d !== closed);
  while (chosen.length < sessionsLeft && free.length > 0) {
    let best = 0;
    let bestGap = -1;
    free.forEach((d, i) => {
      const gap = chosen.length ? Math.min(...chosen.map((c) => Math.abs(dayNumber(c) - dayNumber(d)))) : 99;
      if (gap > bestGap) {
        best = i;
        bestGap = gap;
      }
    });
    chosen.push(...free.splice(best, 1));
  }
  return chosen.sort();
}

/** Splits n sets into near-equal pieces of at most `size` (SETS_PER_PIECE by default): 7 -> [3, 2, 2]. */
export function splitSets(n: number, size = SETS_PER_PIECE): number[] {
  const total = Math.floor(n);
  if (!Number.isFinite(total) || total < 1) return [];
  const k = Math.ceil(total / size);
  const base = Math.floor(total / k);
  const extra = total % k;
  return Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0));
}

export function planCatchUp(input: CatchUpInput): CatchUpPlan {
  const sessionsLeft = Math.max(0, Math.round(input.sessionsPerWeek) - input.sessionsDone);
  const sessionsReached = sessionsLeft === 0;
  const logged = input.logged ?? new Map<string, string[]>();
  const trainingDays = pickTrainingDays(input.days, input.planned, sessionsLeft, new Set(logged.keys()), input.closed);
  if (trainingDays.length === 0) return { trainingDays, additions: [], unmet: [], covered: [], noSessionsLeft: true, sessionsReached };

  const byId = new Map(input.catalogue.map((e) => [e.id, e]));
  const disliked = new Set(input.dislikedIds ?? []);
  const allowed = input.equipment?.length ? new Set<Equipment>([...input.equipment, "Bodyweight"]) : null;
  // Cardio is never a candidate: its routine target is minutes, so it takes no extra sets.
  const usable = (e: Exercise | undefined): e is Exercise => !!e && !isCardio(e.id) && !disliked.has(e.id) && (!allowed || allowed.has(e.equipment));
  const trains = (e: Exercise | undefined, m: MuscleGroup) => !!e && e.muscle_groups.includes(m);

  const dayRoutine = new Map(trainingDays.map((d) => [d, input.routines.get(input.planned.find((p) => p.date === d)?.routine_id ?? "")]));
  const onDay = new Map(trainingDays.map((d) => [d, new Set(dayRoutine.get(d)?.exercises.map((e) => e.exercise_id) ?? [])]));
  const added = new Map<string, CatchUpAddition[]>(trainingDays.map((d) => [d, []]));
  /** Sets on a training day: its routine's target sets plus what this plan has added there. */
  const setsOn = (d: string) =>
    (dayRoutine.get(d)?.exercises.reduce((n, e) => n + e.target_sets, 0) ?? 0) + added.get(d)!.reduce((n, a) => n + a.sets, 0);
  // Days already done this week count for recovery too, through the routine they used and any workout logged that day.
  const doneRoutine = new Map(input.planned.filter((p) => p.status === "done").map((p) => [p.date, input.routines.get(p.routine_id ?? "")]));
  const trainsOn = (d: string, m: MuscleGroup) =>
    [...((dayRoutine.get(d) ?? doneRoutine.get(d))?.exercises ?? []), ...(added.get(d) ?? [])].some((e) => trains(byId.get(e.exercise_id), m)) ||
    (logged.get(d) ?? []).some((id) => trains(byId.get(id), m));
  // The user's own routines only: earlier catch-up copies must not feed the next plan.
  const routineIds = [...new Set([...input.routines.values()].filter((r) => !isCatchUpRoutine(r.name)).flatMap((r) => r.exercises.map((e) => e.exercise_id)))];

  /** The user's own exercises for a muscle: routines, then history, then favourites, then the catalogue ranking. */
  const candidates = (m: MuscleGroup): string[] => {
    const mine = routineIds.filter((id) => trains(byId.get(id), m) && usable(byId.get(id)));
    const logged = [...input.history.entries()]
      .filter(([id]) => trains(byId.get(id), m) && usable(byId.get(id)))
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
    const fav = input.favorites.filter((id) => trains(byId.get(id), m) && usable(byId.get(id)));
    const ranked = suggestForMuscle(input.catalogue.filter(usable), m, 6, input.favorites).map((e) => e.id);
    return [...new Set([...mine, ...logged, ...fav, ...ranked])];
  };

  // Sets already planned on the training days count toward the targets even though they are not done yet,
  // credited like done sets (creditSets: half a set for a secondary muscle) so goals and the plan agree.
  const planned: Record<string, number> = {};
  for (const d of trainingDays) {
    for (const e of dayRoutine.get(d)?.exercises ?? []) creditSets(planned, byId.get(e.exercise_id), e.target_sets);
  }
  const covered: CatchUpPlan["covered"] = [];
  const needs = input.behind
    .map((b) => {
      const c = Math.min(b.remaining, planned[b.muscle] ?? 0);
      if (c > 0) covered.push({ muscle: b.muscle, sets: c });
      // Half sets left over from secondary credit round up: only whole sets can be added.
      return { muscle: b.muscle, remaining: Math.ceil(b.remaining - c) };
    })
    .filter((n) => n.remaining > 0);

  // Sets still needed per muscle. An exercise that trains two behind muscles counts toward both.
  const left = new Map(needs.map((n) => [n.muscle, n.remaining]));
  const pickCache = new Map<MuscleGroup, string[]>();
  const picksFor = (m: MuscleGroup) => {
    if (!pickCache.has(m)) pickCache.set(m, candidates(m));
    return pickCache.get(m)!;
  };
  // Only the top few muscles get sets: focus muscles first, then big ones furthest behind, then small ones
  // if places are left. A muscle no usable exercise trains takes no place. The rest stay unmet, so they
  // show as no room this week.
  const focus = new Set(input.focus ?? []);
  const group = (m: MuscleGroup) => (focus.has(m) ? 0 : SMALL_MUSCLES.includes(m) ? 2 : 1);
  // Muscles Catch up already added sets for this week keep their places (first, or used up once they
  // need nothing more), so an add never makes room for muscles that did not fit.
  const kept = new Set(input.added ?? []);
  const places = Math.max(0, TOP_MUSCLES - [...kept].filter((m) => !needs.some((n) => n.muscle === m)).length);
  const top = needs
    .filter((n) => picksFor(n.muscle).length > 0)
    .map((n, i) => ({ ...n, i, g: group(n.muscle) }))
    .sort((a, b) => Number(kept.has(b.muscle)) - Number(kept.has(a.muscle)) || a.g - b.g || b.remaining - a.remaining || a.i - b.i)
    .slice(0, places);
  const pieces = top.reduce((n, x) => n + splitSets(x.remaining).length, 0);
  const openDays = trainingDays.filter((d) => d !== input.closed);
  const slots = openDays.reduce((n, d) => n + Math.max(0, MAX_PER_DAY - onDay.get(d)!.size), 0);
  const scarce = pieces > slots;
  // Sets the open days can still take. When that is less than a full first piece for every top muscle,
  // the pieces get smaller (for example 2, 2 and 2 on one day) so each top muscle gets a share.
  // A free day, or one whose routine Catch up itself made there on a free day, may take the larger allowance.
  // The user's own routine, or a "+ catch up" copy of it, keeps the smaller one.
  const addedCap = (d: string) => {
    const r = dayRoutine.get(d);
    return !r || r.name === CATCH_UP_NAME ? MAX_ADDED_SETS_FREE_DAY : MAX_ADDED_SETS_PER_DAY;
  };
  const room = openDays.reduce((n, d) => n + Math.max(0, Math.min(addedCap(d) - (input.used?.get(d) ?? 0), MAX_SETS_PER_DAY - setsOn(d))), 0);
  const firstPieces = top.reduce((n, x) => n + Math.min(SETS_PER_PIECE, x.remaining), 0);
  const pieceSize = room < firstPieces ? Math.max(1, Math.floor(room / top.length)) : SETS_PER_PIECE;

  /** Sets Catch up adds on a day: earlier adds (input.used) plus what this plan adds there. */
  const used = input.used ?? new Map<string, number>();
  const addedOn = (d: string) => (used.get(d) ?? 0) + added.get(d)!.reduce((n, a) => n + a.sets, 0);
  /** Sets an exercise can still take on a day: under MAX_SETS added, and routine target plus added under MAX_CATCH_UP_SETS_PER_EXERCISE. */
  const headroom = (d: string, id: string) => {
    const prior = added.get(d)!.find((a) => a.exercise_id === id)?.sets ?? 0;
    const routineSets = dayRoutine.get(d)?.exercises.find((e) => e.exercise_id === id)?.target_sets ?? 0;
    return Math.min(MAX_SETS - prior, MAX_CATCH_UP_SETS_PER_EXERCISE - routineSets - prior);
  };

  /**
   * Puts up to `sets` sets for a muscle on the best day with room; `whole` only takes a day with room for all of them.
   * `cap` is the most exercises a day may hold.
   */
  const place = (muscle: MuscleGroup, picks: string[], sets: number, whole: boolean, cap: number): { item: CatchUpAddition; gave: number } | null => {
    // Days whose routine already trains the muscle come first, then free days, then other routines,
    // then days next to a day that trains the muscle (recovery; still used when nothing else fits).
    const open = openDays
      .map((d, i) => {
        const r = dayRoutine.get(d);
        const has = r?.exercises.some((e) => trains(byId.get(e.exercise_id), muscle));
        // The day before the first day and after the last are checked too, through input.logged and done rows.
        const near = trainsOn(shiftDay(d, -1), muscle) || trainsOn(shiftDay(d, 1), muscle);
        return { d, i, rank: has ? 0 : near ? 3 : r ? 2 : 1, load: added.get(d)!.length };
      })
      .sort((a, b) => a.rank - b.rank || a.load - b.load || a.i - b.i);

    for (const { d } of open) {
      // The one extra exercise is for a day Catch up has not added to before.
      if (cap > MAX_PER_DAY && (used.get(d) ?? 0) > 0) continue;
      // A day at either set cap takes nothing more, not even extra sets.
      const room = Math.min(MAX_SETS_PER_DAY - setsOn(d), addedCap(d) - addedOn(d));
      if (room <= 0 || (whole && room < sets)) continue;
      const list = added.get(d)!;
      // A routine exercise already at MAX_CATCH_UP_SETS_PER_EXERCISE is skipped: another exercise or day takes the sets.
      const mineHere = dayRoutine.get(d)?.exercises.find((e) => trains(byId.get(e.exercise_id), muscle) && usable(byId.get(e.exercise_id)) && headroom(d, e.exercise_id) > 0);
      // A full day (routine plus additions) only takes more sets on an exercise it already has for this muscle.
      const full = onDay.get(d)!.size + list.filter((a) => !a.in_routine).length >= cap;
      let id: string | undefined;
      if (full) id = list.find((a) => a.muscle === muscle && headroom(d, a.exercise_id) > 0)?.exercise_id ?? mineHere?.exercise_id;
      else if (mineHere) id = mineHere.exercise_id;
      else {
        // Among the first few fresh picks, prefer equipment the day does not use yet, for variety.
        const fresh = picks.filter((p) => !onDay.get(d)!.has(p) && !list.some((a) => a.exercise_id === p));
        const equipmentUsed = new Set([...onDay.get(d)!, ...list.map((a) => a.exercise_id)].map((x) => byId.get(x)?.equipment));
        // With no fresh pick left, more sets on the muscle's own addition there.
        id = fresh.slice(0, 3).find((p) => !equipmentUsed.has(byId.get(p)?.equipment)) ?? fresh[0] ?? list.find((a) => a.muscle === muscle && headroom(d, a.exercise_id) > 0)?.exercise_id;
      }
      if (!id) continue;
      const want = Math.min(sets, room);
      const prior = list.find((a) => a.exercise_id === id);
      if (prior) {
        const gave = Math.min(want, headroom(d, id));
        if (gave <= 0) continue;
        prior.sets += gave;
        return { item: prior, gave };
      }
      const give = Math.min(want, headroom(d, id));
      const item: CatchUpAddition = { exercise_id: id, muscle, date: d, sets: give, reason: "", in_routine: onDay.get(d)!.has(id), also: [] };
      list.push(item);
      return { item, gave: give };
    }
    return null;
  };

  /**
   * Places the next piece (up to pieceSize sets) of a muscle. Returns true when the whole piece
   * went on and the muscle still needs more, so it stays in the next round.
   */
  const placePiece = (muscle: MuscleGroup, cap = MAX_PER_DAY): boolean => {
    const before = left.get(muscle) ?? 0;
    const piece = splitSets(Math.ceil(before), pieceSize)[0];
    if (!piece) return false;
    let picks = picksFor(muscle);
    if (scarce) {
      // Short on slots: prefer exercises that also train another muscle that is still behind (stable, so personal order holds on ties).
      const extra = (id: string) => (byId.get(id)?.muscle_groups ?? []).filter((g) => g !== muscle && (left.get(g) ?? 0) > 0).length;
      picks = picks.map((id, i) => ({ id, i, n: extra(id) })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.id);
    }
    // A piece goes whole to the first day with room for it; if no day has, what fits goes on, and the rest
    // to the next day with room. No day ever goes past MAX_SETS_PER_DAY.
    let rest = piece;
    while (rest > 0) {
      const placed = place(muscle, picks, rest, true, cap) ?? place(muscle, picks, rest, false, cap);
      if (!placed) break;
      const { item, gave } = placed;
      rest -= gave;
      // Credit every behind muscle of the exercise the way creditSets does: full for a primary, half for a secondary.
      const credited = creditSets({}, byId.get(item.exercise_id), gave);
      for (const [g, c] of Object.entries(credited) as [MuscleGroup, number][]) {
        const cur = left.get(g);
        if (cur === undefined || cur <= 0) continue;
        left.set(g, Math.max(0, cur - c));
        if (g !== item.muscle && !item.also.includes(g) && byId.get(item.exercise_id)?.muscle_groups.includes(g)) item.also.push(g);
      }
      item.reason = reasonFor(item.muscle, item.also);
    }
    // A muscle whose count did not move would never finish, so it leaves the rounds too.
    const after = left.get(muscle) ?? 0;
    return rest === 0 && after > 0 && after < before;
  };

  // Every top muscle gets one piece first, in the top order, so each gets a share when the room allows.
  // Then focus muscles, then big ones, then small ones take what is left. Inside each group the room is
  // shared fairly: one piece per muscle per round, so no muscle takes it all.
  const going = new Set(top.filter((n) => placePiece(n.muscle)).map((n) => n.muscle));
  for (const g of [0, 1, 2]) {
    let turn = top.filter((n) => n.g === g && going.has(n.muscle)).map((n) => n.muscle);
    while (turn.length > 0) turn = turn.filter((m) => placePiece(m));
  }
  // A top muscle that got nothing may take one more exercise on a day already at MAX_PER_DAY.
  for (const n of top) if (left.get(n.muscle) === n.remaining) placePiece(n.muscle, MAX_PER_DAY + 1);

  const unmet: CatchUpPlan["unmet"] = needs.map((n) => ({ muscle: n.muscle, sets: Math.ceil(left.get(n.muscle) ?? 0) })).filter((u) => u.sets > 0);
  const additions = trainingDays.flatMap((d) => bigFirst(added.get(d)!, (id) => byId.get(id)));
  return { trainingDays, additions, unmet, covered, noSessionsLeft: false, sessionsReached };
}

/** Compound exercises before isolation ones, otherwise in the order given (stable). */
export function bigFirst<T extends { exercise_id: string }>(items: T[], get: (id: string) => Pick<Exercise, "mechanic"> | undefined): T[] {
  const rank = (a: T) => (get(a.exercise_id)?.mechanic === "compound" ? 0 : 1);
  return [...items].sort((a, b) => rank(a) - rank(b));
}

function reasonFor(muscle: MuscleGroup, also: MuscleGroup[]): string {
  return also.length ? `Brings ${muscle} to target, also ${also.join(" and ")}` : `Brings ${muscle} to target`;
}
