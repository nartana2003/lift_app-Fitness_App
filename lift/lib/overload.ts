// Rule-based progressive overload suggestion (instant, offline).

import type { Equipment } from "./muscles";
import { fmtWeight, type Unit } from "./units";
import { E1RM_MAX_REPS, e1rm } from "./prs";

export type LoggedSet = { reps: number; weight: number; rir?: number | null; is_warmup?: boolean };

export type RepRange = { min: number; max: number };

export type Suggestion = {
  sets: number;
  reps: number;
  weight: number;
  reason: string;
  /** Set when a busy week held the weight instead of raising it; the card then shows the reason. */
  held?: boolean;
  /** Set when time off since the last session lowered the target; the card then shows the reason. */
  timeOff?: boolean;
};

export function parseRepRange(s: string | undefined, fallback: RepRange = { min: 8, max: 12 }): RepRange {
  if (!s) return fallback;
  const m = s.match(/(\d+)\s*[-–]\s*(\d+)/);
  if (m) return { min: Number(m[1]), max: Number(m[2]) };
  const n = parseInt(s, 10); // "10" or timed "45s"
  return Number.isFinite(n) && n > 0 ? { min: n, max: n } : fallback;
}

export function increment(equipment: Equipment | string): number {
  switch (equipment) {
    case "Barbell":
      return 2.5;
    case "Dumbbell":
      return 1;
    case "Kettlebell":
      return 2;
    case "Machine/Cable":
      return 2.5;
    default:
      return 0; // bodyweight/bands: progress reps instead
  }
}

const roundTo = (x: number, step: number) => (step > 0 ? Math.round(x / step) * step : x);
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Primary muscles that make a lift lower body (bigger weight steps). Anything else, or unknown, is upper body. */
const LOWER_BODY: readonly string[] = ["Quads", "Hamstrings", "Glutes", "Hips/Adductors/Abductors", "Calves", "Lower back"];

/** Reps left in the tank the capacity rule aims for. */
const TARGET_RIR = 2;
/** History the suggestion reads: up to this many sessions from the last this many days. */
const WINDOW_SESSIONS = 3;
const WINDOW_DAYS = 42;
const DAY_MS = 864e5;

/** One past session of the exercise: its start time (ISO) and its sets. */
export type LoggedSession = { date: string; sets: LoggedSet[] };

/** e1rm() rounds to 0.1, so add back its worst-case error before flooring: hitting the target exactly must not read as short. */
const E1RM_ROUNDING = 0.05;

const floorTo = (x: number, step: number) => (step > 0 ? Math.floor(x / step + 1e-9) * step : x);

/**
 * The typical value: the lower median. Of 3 sets, 2 must reach it, so one
 * weak set (usually the last, from fatigue) does not hold back progress, but
 * one strong set cannot carry a weak session either.
 */
export const typical = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];

/** A session's working sets (warm-ups never count), or null when there are none. */
function summarize(s: LoggedSession) {
  const work = s.sets.filter((x) => !x.is_warmup && x.reps > 0);
  if (work.length === 0) return null;
  const top = Math.max(...work.map((x) => x.weight));
  const atTop = work.filter((x) => x.weight === top);
  const rated = atTop.filter((x) => x.rir != null);
  return {
    time: Date.parse(s.date),
    sets: work.length,
    top,
    /** Typical reps at the top weight. */
    reps: typical(atTop.map((x) => x.reps)),
    fewest: Math.min(...atTop.map((x) => x.reps)),
    /** Typical reps + RIR at the top weight, from the sets with RIR logged; null when none has it. */
    capacity: rated.length ? typical(rated.map((x) => x.reps + (x.rir ?? 0))) : null,
    /** Best estimated 1RM over every working set, lighter back-off sets included. */
    e1: Math.max(...work.map((x) => e1rm(x.weight, x.reps, x.rir))),
  };
}

/**
 * Decide today's target from the past sessions of this exercise (most recent
 * last). It reads up to the last 3 sessions from the last 6 weeks, or only the
 * most recent one when none is that recent. Each session is judged by its
 * typical set at the top weight; lighter working sets count toward its e1RM.
 * - 14 to 27 days off: about 95% of last time's weight; 28 to 55 days: about 90%; 56+ days: about 80%.
 *   Trained lifters keep nearly all their strength for about 3 weeks off and typically lose 5-10% over 1-2 months.
 * - Drop about 5%: reps missed at this weight in 2 of the last 3 sessions
 *   (the latest one included), or the e1RM fell in each of the last 3 sessions
 *   at one and the same top weight (so the latest did not progress). A new
 *   weight after a drop gets its own first try.
 *   A single miss holds the weight at the bottom of the range.
 * - With RIR logged on the top sets, the weight follows the latest e1RM: the
 *   heaviest step that still predicts range.min reps at RIR 2. An increase is
 *   capped at the usual step (2.5% upper body, 5% lower body, at least one
 *   equipment step); a decrease is one step at most.
 * - Without RIR, double progression: the top of the range adds weight, else
 *   add a rep. Weight up resets reps to range.min.
 * Bodyweight and bands (no weight step) progress reps only.
 * Training-load hold: when the above would raise the weight and `highLoad` names a
 * muscle with an unusually busy week (lib/trainingLoad.ts), keep last time's top
 * weight and take the reps of the same-weight step instead. It never touches
 * drops, time off or reps-only progression.
 */
export function suggest(
  sessions: LoggedSession[],
  range: RepRange,
  equipment: Equipment | string,
  muscles: readonly string[] = [],
  now: Date = new Date(),
  highLoad: string | null = null,
  /** Writes a weight inside the reason. Plain kg number by default. */
  fmt: (kg: number) => string = String,
): Suggestion | null {
  const all = sessions.map(summarize).filter((s) => s !== null);
  if (all.length === 0) return null;
  const recent = all.filter((s) => now.getTime() - s.time <= WINDOW_DAYS * DAY_MS).slice(-WINDOW_SESSIONS);
  const window = recent.length ? recent : all.slice(-1);
  const last = window[window.length - 1];
  const { top, sets } = last;
  const step = increment(equipment);
  const every = (reps: number) => (last.fewest >= reps ? "every set" : "most sets");

  // Time off: start lighter, whatever the sessions before said.
  const days = Math.floor((now.getTime() - last.time) / DAY_MS);
  if (days >= 14) {
    const pct = days >= 56 ? 80 : days >= 28 ? 90 : 95;
    const reason = `Back after ${Math.floor(days / 7)} weeks. Start at ${pct}%.`;
    if (step === 0) return { sets, reps: Math.max(1, Math.round((last.reps * pct) / 100)), weight: top, reason, timeOff: true };
    return { sets, reps: range.min, weight: Math.min(top, round2(roundTo((top * pct) / 100, step))) || top, reason, timeOff: true };
  }

  // Drops. Only misses at this same weight count, so a new weight after a drop gets its own first try.
  const missed = last.reps < range.min;
  const drop = round2(Math.min(roundTo(top * 0.95, step), top - step));
  if (step > 0 && drop > 0) {
    const misses = window.filter((s) => s.top === top && s.reps < range.min).length;
    if (missed && misses >= 2) {
      return { sets, reps: range.min, weight: drop, reason: `Missed ${range.min} reps in ${misses} of the last ${window.length} sessions. Drop to ${fmt(drop)} and rebuild.` };
    }
    if (window.length === WINDOW_SESSIONS && window.every((s, i) => s.top === top && (i === 0 || s.e1 < window[i - 1].e1))) {
      return { sets, reps: range.min, weight: drop, reason: `Estimated strength fell 3 sessions in a row. Drop to ${fmt(drop)} and rebuild.` };
    }
  }
  if (missed) {
    return { sets, reps: range.min, weight: top, reason: `Stay at ${fmt(top)} and aim for ${range.min}+ reps on every set.` };
  }

  // Bodyweight and bands: reps only.
  if (step === 0 && last.reps >= range.max) {
    return { sets, reps: last.reps + 1, weight: top, reason: `Hit ${last.reps} on ${every(last.reps)}. Add a rep.` };
  }

  const cap = last.capacity;
  // Same weight: add a rep, more with reps to spare.
  const sameReps = Math.min(range.max, last.reps + 1 + (cap === null ? 0 : Math.max(0, cap - TARGET_RIR - last.reps)));
  if (step > 0) {
    // Heaviest step at which the latest e1RM predicts range.min reps at RIR 2 (reps capped as in e1rm()).
    const fit = cap === null ? null : round2(floorTo((last.e1 + E1RM_ROUNDING) / (1 + Math.min(E1RM_MAX_REPS, range.min + TARGET_RIR) / 30), step));
    const hitTop = last.reps >= range.max;
    if (hitTop || (fit !== null && ((cap ?? 0) >= range.max + TARGET_RIR || fit >= top + step))) {
      const pct = muscles.some((m) => LOWER_BODY.includes(m)) ? 0.05 : 0.025;
      const most = top + Math.max(step, roundTo(top * pct, step));
      if (highLoad) {
        return { sets, reps: sameReps, weight: top, reason: `High ${highLoad.toLowerCase()} volume this week. Hold at ${fmt(top)}.`, held: true };
      }
      const w = round2(fit === null ? most : Math.min(most, Math.max(top + step, fit)));
      const reason = hitTop ? `Hit ${range.max} on ${every(range.max)}. Go up to ${fmt(w)}.` : `Reps to spare at ${fmt(top)}. Go up to ${fmt(w)}.`;
      return { sets, reps: range.min, weight: w, reason };
    }
    if (fit !== null && fit < top) {
      const w = round2(Math.max(top - step, fit));
      if (w > 0) return { sets, reps: range.min, weight: w, reason: `Little left in the tank at ${fmt(top)}. Ease to ${fmt(w)}.` };
    }
  }

  // Inside the range: add a rep, more with reps to spare.
  return { sets, reps: sameReps, weight: top, reason: `Same weight, add a rep to every set (target ${sameReps}).` };
}

/** True when the suggestion is just last session's top sets again (same weight, reps and set count). */
export function repeatsLast(s: Suggestion, last: LoggedSet[]): boolean {
  const work = last.filter((x) => !x.is_warmup && x.reps > 0);
  if (work.length === 0) return false;
  const top = Math.max(...work.map((x) => x.weight));
  const atTop = work.filter((x) => x.weight === top);
  return s.weight === top && s.sets === atTop.length && atTop.every((x) => x.reps === s.reps);
}

export function formatSets(sets: LoggedSet[], unit: Unit = "kg"): string {
  const work = sets.filter((s) => !s.is_warmup && s.reps > 0);
  if (work.length === 0) return "";
  const top = Math.max(...work.map((s) => s.weight));
  const atTop = work.filter((s) => s.weight === top);
  const reps = atTop.map((s) => s.reps);
  const same = reps.every((r) => r === reps[0]);
  const w = fmtWeight(top, unit);
  return same ? `${atTop.length}×${reps[0]} @ ${w}` : `${reps.join("/")} @ ${w}`;
}
