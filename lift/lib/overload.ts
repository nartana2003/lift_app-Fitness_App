// Rule-based progressive overload suggestion (instant, offline).

import type { Equipment } from "./muscles";
import { fmtWeight, type Unit } from "./units";
import { e1rm } from "./prs";

export type LoggedSet = { reps: number; weight: number; rir?: number | null; is_warmup?: boolean };

export type RepRange = { min: number; max: number };

export type Suggestion = {
  sets: number;
  reps: number;
  weight: number;
  reason: string;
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

/** Working sets at the session's top weight, or null when there are none. */
function topSets(sets: LoggedSet[] | undefined) {
  const work = (sets ?? []).filter((s) => !s.is_warmup && s.reps > 0);
  if (work.length === 0) return null;
  const weight = Math.max(...work.map((s) => s.weight));
  const atTop = work.filter((s) => s.weight === weight);
  return { weight, atTop, minReps: Math.min(...atTop.map((s) => s.reps)) };
}

/**
 * Decide today's target from the last sessions of this exercise (up to 3,
 * most recent last). The most recent session decides, from its sets at the
 * top weight (double progression). With RIR logged on the first top set,
 * capacity = reps + RIR: 2+ reps past the top of the range adds weight, and
 * inside the range the rep target rises by the reps to spare above RIR 2.
 * Weight goes up by about 2.5% (upper body) or 5% (lower body, from
 * `muscles`), never less than one equipment step. Missed reps hold the weight;
 * a second miss in a row at the same weight drops about 5%.
 * Bodyweight and bands (no weight step) progress reps only.
 */
export function suggest(
  sessions: LoggedSet[][],
  range: RepRange,
  equipment: Equipment | string,
  muscles: readonly string[] = [],
): Suggestion | null {
  const last = topSets(sessions[sessions.length - 1]);
  if (!last) return null;
  const { weight: top, atTop, minReps } = last;
  const sets = atTop.length;
  const step = increment(equipment);
  const rir = atTop[0].rir;

  // Missed the bottom of the range: hold, or drop after two misses in a row at this same weight
  // (after a drop, the new weight gets its own first try).
  if (minReps < range.min) {
    const prev = topSets(sessions[sessions.length - 2]);
    const w = round2(Math.min(roundTo(top * 0.95, step), top - step));
    if (step > 0 && prev && prev.weight === top && prev.minReps < range.min && w > 0) {
      return { sets, reps: range.min, weight: w, reason: `Missed ${range.min} reps twice in a row. Drop to ${w} and rebuild.` };
    }
    return { sets, reps: range.min, weight: top, reason: `Stay at ${top} and aim for ${range.min}+ reps on every set.` };
  }

  // Bodyweight and bands: reps only.
  if (step === 0 && minReps >= range.max) {
    return { sets, reps: minReps + 1, weight: top, reason: `Hit ${minReps} on every set. Add a rep.` };
  }

  const capacity = rir != null ? atTop[0].reps + rir : null;
  if (step > 0 && (minReps >= range.max || (capacity !== null && capacity >= range.max + TARGET_RIR))) {
    const pct = muscles.some((m) => LOWER_BODY.includes(m)) ? 0.05 : 0.025;
    let w = round2(top + Math.max(step, roundTo(top * pct, step)));
    if (capacity !== null) {
      // Heaviest step at which the estimate still predicts range.min + 2 reps, at least one step.
      const most = e1rm(top, atTop[0].reps, rir) / (1 + (range.min + TARGET_RIR) / 30);
      const steps = Math.max(1, Math.floor((most - top) / step + 1e-9));
      w = Math.min(w, round2(top + steps * step));
    }
    const reason = minReps >= range.max ? `Hit ${range.max} on every set. Go up to ${w}.` : `Reps to spare at ${top}. Go up to ${w}.`;
    return { sets, reps: range.min, weight: w, reason };
  }

  // Inside the range: add a rep, more with reps to spare.
  const reps = Math.min(range.max, minReps + 1 + Math.max(0, (rir ?? TARGET_RIR) - TARGET_RIR));
  return { sets, reps, weight: top, reason: `Same weight, add a rep to every set (target ${reps}).` };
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
