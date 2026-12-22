// Spotting lifts that have stopped improving.
import { isCardio } from "./cardio";
import { e1rm } from "./prs";

export type SessionPoint = { date: string; sets: { reps: number; weight: number; rir?: number | null; is_warmup?: boolean }[] };

export type Plateau = {
  exerciseId: string;
  weeks: number;
  /** Best average top e1RM over 3 sessions in a row. 0 when the lift is judged by reps. */
  bestE1rm: number;
  /** Average top e1RM of the latest 3 sessions. 0 when the lift is judged by reps. */
  lastE1rm: number;
  /** Set only for a lift done without weight (bodyweight, bands): the same two averages, in best reps per session. */
  reps: { best: number; last: number } | null;
  sessions: number;
  advice: string;
};

const WEEK = 7 * 864e5;
/** Sessions averaged together, so one fluke session does not set the bar. */
const WINDOW = 3;
const LOOKBACK_WEEKS = 8;
const MIN_SESSIONS = 4;

const working = (s: SessionPoint) => s.sets.filter((x) => !x.is_warmup && x.reps > 0);

const round1 = (x: number) => Math.round(x * 10) / 10;

/** e1rm() without its rep cap: only used to tell equal capped scores apart. */
const uncapped = (weight: number, reps: number, rir?: number | null) => {
  const eff = reps + (rir ?? 0);
  return eff === 1 ? weight : round1(weight * (1 + eff / 30));
};

/** A session's score `v` (top e1RM) and its tie-breaker `raw`: the best uncapped value of the sets that reach it. */
function scoreE1rm(s: SessionPoint) {
  const sets = working(s).map((x) => ({ v: e1rm(x.weight, x.reps, x.rir), raw: uncapped(x.weight, x.reps, x.rir) }));
  const v = Math.max(...sets.map((x) => x.v));
  return { v, raw: Math.max(...sets.filter((x) => x.v === v).map((x) => x.raw)) };
}

/** Score of a session without weight: its best reps. */
function scoreReps(s: SessionPoint) {
  const v = Math.max(...working(s).map((x) => x.reps));
  return { v, raw: v };
}

/** Averages closer than this are equal (float error). */
const EPS = 1e-6;

/**
 * A lift has plateaued when, over about the last 8 weeks (at least 4
 * sessions), the average top estimated 1RM of the latest 3 sessions is not
 * above the best 3-session average, and that best stretch ended `minWeeks` or
 * more before the latest session. e1RM counts at most 12 reps, so equal
 * averages are compared again without that cap: more reps past 12 is progress.
 * A lift with no weight in any session of the lookback is judged by its best
 * reps per session instead. Cardio is never flagged. A break of 3+ weeks since the last session
 * is not a plateau. With RIR logged, effort rising at the same weight over the
 * last 3 sessions in the lookback flags early (see fatigued).
 */
export function detectPlateau(
  exerciseId: string,
  sessions: SessionPoint[],
  opts: { minWeeks?: number; now?: Date } = {},
): Plateau | null {
  const minWeeks = opts.minWeeks ?? 3;
  const now = opts.now ?? new Date();

  if (isCardio(exerciseId)) return null;

  const worked = sessions
    .map((s) => ({ t: Date.parse(s.date), s }))
    .filter((p) => Number.isFinite(p.t) && working(p.s).length > 0)
    .sort((a, b) => a.t - b.t);
  if (worked.length < WINDOW) return null;
  const from = worked[worked.length - 1].t - LOOKBACK_WEEKS * WEEK;
  const byReps = worked.every((p) => p.t < from || working(p.s).every((x) => x.weight === 0));
  const all = worked.map((p) => ({ ...p, ...(byReps ? scoreReps : scoreE1rm)(p.s) })).filter((p) => p.v > 0);
  if (all.length < WINDOW) return null;

  // A long break isn't a plateau.
  const last = all[all.length - 1];
  if (now.getTime() - last.t > 3 * WEEK) return null;

  const points = all.filter((p) => p.t >= last.t - LOOKBACK_WEEKS * WEEK);
  if (points.length >= MIN_SESSIONS) {
    // Rolling average of 3 sessions in a row; the first best wins a tie, so the latest is never above it.
    let best = { avg: 0, raw: 0, end: 0, i: 0 };
    let latest = 0;
    for (let i = WINDOW - 1; i < points.length; i++) {
      const avg = (points[i].v + points[i - 1].v + points[i - 2].v) / WINDOW;
      const raw = (points[i].raw + points[i - 1].raw + points[i - 2].raw) / WINDOW;
      if (avg > best.avg + EPS || (avg > best.avg - EPS && raw > best.raw + EPS)) best = { avg, raw, end: points[i].t, i };
      latest = avg;
    }
    const weeks = Math.floor((last.t - best.end) / WEEK);
    if (weeks >= minWeeks) {
      return {
        exerciseId,
        weeks,
        bestE1rm: byReps ? 0 : round1(best.avg),
        lastE1rm: byReps ? 0 : round1(latest),
        reps: byReps ? { best: round1(best.avg), last: round1(latest) } : null,
        sessions: points.length - best.i,
        advice: byReps ? repsAdviceFor(weeks) : adviceFor(weeks),
      };
    }
  }

  const recent = points.slice(-WINDOW);
  if (!byReps && recent.length === WINDOW && fatigued(recent.map((p) => p.s))) {
    return {
      exerciseId,
      weeks: Math.floor((last.t - recent[0].t) / WEEK),
      bestE1rm: round1(Math.max(...recent.map((p) => p.v))),
      lastE1rm: round1(last.v),
      reps: null,
      sessions: WINDOW,
      advice: FATIGUE_ADVICE,
    };
  }
  return null;
}

export const FATIGUE_ADVICE = "The same weight is getting harder each session. Take a lighter week (about 60% of your usual weight), then build back up.";

/**
 * Same top weight in every session, the logged RIR of the first top set went
 * down each session, and its reps did not rise. Only with RIR logged.
 */
function fatigued(sessions: SessionPoint[]): boolean {
  const tops = sessions.map((s) => {
    const work = working(s);
    const w = Math.max(...work.map((x) => x.weight));
    return { w, set: work.find((x) => x.weight === w)! };
  });
  return tops.every((p, i) => {
    if (p.set.rir == null) return false;
    if (i === 0) return true;
    const prev = tops[i - 1];
    return p.w === prev.w && p.set.rir < prev.set.rir! && p.set.reps <= prev.set.reps;
  });
}

function adviceFor(weeks: number): string {
  if (weeks >= 6) return "Take a lighter week (about 60% of your usual weight), then build back up.";
  if (weeks >= 4) return "Try a different rep range, or swap in a close variation for a few weeks.";
  return "Add one set, or aim for one more rep per set before adding weight.";
}

/** The same steps for a lift without weight. */
function repsAdviceFor(weeks: number): string {
  if (weeks >= 6) return "Take an easier week (about 60% of your usual reps), then build back up.";
  if (weeks >= 4) return "Try a harder variation, or a different rep range, for a few weeks.";
  return "Add one set, or aim for one more rep per set.";
}
