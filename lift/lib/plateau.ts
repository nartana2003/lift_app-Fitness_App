// Spotting lifts that have stopped improving.
import { e1rm } from "./prs";

export type SessionPoint = { date: string; sets: { reps: number; weight: number; rir?: number | null; is_warmup?: boolean }[] };

export type Plateau = {
  exerciseId: string;
  weeks: number;
  /** Best average top e1RM over 3 sessions in a row. */
  bestE1rm: number;
  /** Average top e1RM of the latest 3 sessions. */
  lastE1rm: number;
  sessions: number;
  advice: string;
};

const WEEK = 7 * 864e5;
/** Sessions averaged together, so one fluke session does not set the bar. */
const WINDOW = 3;
const LOOKBACK_WEEKS = 8;
const MIN_SESSIONS = 4;

const working = (s: SessionPoint) => s.sets.filter((x) => !x.is_warmup && x.reps > 0);

const topE1rm = (s: SessionPoint) => {
  const work = working(s);
  return work.length ? Math.max(...work.map((x) => e1rm(x.weight, x.reps, x.rir))) : 0;
};

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * A lift has plateaued when, over about the last 8 weeks (at least 4
 * sessions), the average top estimated 1RM of the latest 3 sessions is not
 * above the best 3-session average, and that best stretch ended `minWeeks` or
 * more before the latest session. A break of 3+ weeks since the last session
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

  const all = sessions
    .map((s) => ({ t: Date.parse(s.date), v: topE1rm(s), s }))
    .filter((p) => Number.isFinite(p.t) && p.v > 0)
    .sort((a, b) => a.t - b.t);
  if (all.length < WINDOW) return null;

  // A long break isn't a plateau.
  const last = all[all.length - 1];
  if (now.getTime() - last.t > 3 * WEEK) return null;

  const points = all.filter((p) => p.t >= last.t - LOOKBACK_WEEKS * WEEK);
  if (points.length >= MIN_SESSIONS) {
    // Rolling average of 3 sessions in a row; the first best wins a tie, so the latest is never above it.
    let best = { avg: 0, end: 0, i: 0 };
    let latest = 0;
    for (let i = WINDOW - 1; i < points.length; i++) {
      const avg = (points[i].v + points[i - 1].v + points[i - 2].v) / WINDOW;
      if (avg > best.avg) best = { avg, end: points[i].t, i };
      latest = avg;
    }
    const weeks = Math.floor((last.t - best.end) / WEEK);
    if (weeks >= minWeeks) {
      return {
        exerciseId,
        weeks,
        bestE1rm: round1(best.avg),
        lastE1rm: round1(latest),
        sessions: points.length - best.i,
        advice: adviceFor(weeks),
      };
    }
  }

  const recent = points.slice(-WINDOW);
  if (recent.length === WINDOW && fatigued(recent.map((p) => p.s))) {
    return {
      exerciseId,
      weeks: Math.floor((last.t - recent[0].t) / WEEK),
      bestE1rm: round1(Math.max(...recent.map((p) => p.v))),
      lastE1rm: round1(last.v),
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
