// @vitest-environment jsdom
// Independent QA of the stall changes: what each screen really tells the user.
import { createElement, Fragment } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import catalogueJson from "@/data/exercises.json";
import { ExerciseCard } from "@/components/workout/ExerciseCard";
import { PlateauCard } from "@/components/progress/PlateauCard";
import { ruleRepRange } from "@/lib/ai/plateau-fix";
import type { Exercise } from "@/lib/exercises";
import { PLATEAU_APPLIED_KEY, lighterWeekSuggestion } from "@/lib/lighterWeek";
import { db } from "@/lib/offline/db";
import { detectPlateau } from "@/lib/plateau";
import { createRoutine } from "@/lib/routines";

const all = catalogueJson as unknown as Exercise[];
const BENCH = all.find((e) => e.id === "Barbell_Bench_Press_-_Medium_Grip")!;
const PUSHUP = all.find((e) => e.id === "Pushups")!;

const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
const DAYS = [45, 38, 31, 24, 17, 10, 3];

async function seed(ex: Exercise, reps: number, weight: number, target_reps?: string) {
  for (const [i, d] of DAYS.entries()) {
    await db.workouts.put({ id: `w${i}`, started_at: ago(d), ended_at: ago(d), notes: null, routine_id: null });
    await db.workout_exercises.put({ id: `we${i}`, workout_id: `w${i}`, exercise_id: ex.id, position: 0 });
    await db.sets.bulkPut([1, 2, 3].map((n) => ({ id: `s${i}-${n}`, workout_exercise_id: `we${i}`, set_no: n, reps, weight, is_warmup: false, completed_at: ago(d), rir: null })));
  }
  await db.active.put({
    key: "active",
    id: "live",
    started_at: new Date().toISOString(),
    routine_id: null,
    name: null,
    exercises: [{ id: "card", exercise_id: ex.id, target_reps, sets: ["a", "b", "c"].map((id) => ({ id, reps: "", weight: "", is_warmup: false, rir: null, done: false })) }],
  });
}

function Workout({ info }: { info: Exercise }) {
  const ex = useLiveQuery(() => db.active.get("active"), [])?.exercises[0];
  return ex ? createElement(ExerciseCard, { ex, info, onPr: () => {}, startOpen: true }) : null;
}

/** An easier week started from the card for a lift without weight, as applyFix stores it. */
const easierWeek = (id: string) =>
  db.meta.put({ key: PLATEAU_APPLIED_KEY, value: { [id]: { kind: "deload", headline: "Easier week", applied_at: ago(1), until: ago(-6), deload_percent: 60, deload_weight: null } } });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => new Response(String(u).endsWith("/exercises.json") ? JSON.stringify([BENCH, PUSHUP]) : "{}")));
});
afterEach(() => vi.unstubAllGlobals());

describe("easier week on a lift without weight: about 60% of the usual reps, as the card promises", () => {
  it("usual 25 push-ups: the workout asks for about 15", async () => {
    await seed(PUSHUP, 25, 0);
    await easierWeek(PUSHUP.id);
    render(createElement(Workout, { info: PUSHUP }));
    const use = await screen.findByRole("button", { name: /^Use suggestion/ });
    expect(use.getAttribute("aria-label")).toContain("3×15");
  });

  it("usual 4 reps: an easier week never asks for more than usual", () => {
    const last = [1, 2, 3].map(() => ({ reps: 4, weight: 0 }));
    const s = lighterWeekSuggestion(last, { min: 8, max: 12 }, "Bodyweight", { percent: 60, weight: null, until: ago(-6) })!;
    expect(s.reps).toBeLessThan(4);
  });

  it("the workout does not talk about weight for it", () => {
    const s = lighterWeekSuggestion([{ reps: 20, weight: 0 }], { min: 8, max: 12 }, "Bodyweight", { percent: 60, weight: null, until: ago(-6) })!;
    expect(s.reason).not.toMatch(/weight/i);
  });

  it("no weight logged on equipment with a weight step is still easier", () => {
    const last = [1, 2, 3].map(() => ({ reps: 8, weight: 0 }));
    const s = lighterWeekSuggestion(last, { min: 8, max: 12 }, "Machine/Cable", { percent: 60, weight: null, until: ago(-6) })!;
    expect(s.reps).toBeLessThan(8);
  });
});

describe("card and workout agree when the lift was added to an empty workout", () => {
  it("a 3-5 routine exists, the workout has no rep target: both give the same direction", async () => {
    await createRoutine({ name: "Strength", exercises: [{ exercise_id: BENCH.id, target_sets: 3, target_reps: "3-5" }] });
    await seed(BENCH, 5, 100);
    render(createElement(Fragment, null, createElement(Workout, { info: BENCH }), createElement(PlateauCard)));
    const card = await screen.findByText(/Go up to 102\.5kg|Drop to|Try a different rep range/, {}, { timeout: 4000 });
    const use = await screen.findByRole("button", { name: /^(Use suggestion|Repeat last session)/ });
    // Both on screen, for the failure message.
    expect({ card: card.textContent, workout: use.getAttribute("aria-label") }).toEqual({
      card: "Hit 5 on every set. Go up to 102.5kg.",
      workout: expect.stringContaining("102.5kg"),
    });
  });
});

describe("a suggested new rep range without weight goes up, never down", () => {
  it.each([3, 10, 15, 25, 40])("from %i reps the top of the range is above it", (reps) => {
    expect(ruleRepRange(reps, null, true).max).toBeGreaterThan(reps);
  });
});

describe("hostile or odd histories", () => {
  const now = new Date();
  const points = (sets: { reps: number; weight: number; rir?: number | null }[][]) => sets.map((s, i) => ({ date: ago(DAYS[i]), sets: s }));

  it("bad dates, empty sets and future sessions do not throw", () => {
    expect(detectPlateau("x", [{ date: "nope", sets: [] }, { date: ago(1), sets: [] }], { now })).toBeNull();
    const future = [-20, -13, -6, -1].map((d) => ({ date: ago(d), sets: [{ reps: 8, weight: 0 }] }));
    expect(() => detectPlateau("x", future, { now })).not.toThrow();
  });

  it("very high reps and very high RIR still read as a finite stall", () => {
    const p = detectPlateau("x", points(DAYS.map(() => [{ reps: 100, weight: 1000, rir: 10 }])), { now })!;
    expect(Number.isFinite(p.bestE1rm)).toBe(true);
    expect(p.weeks).toBe(4);
  });

  it("the same order of sets in another order gives the same answer", () => {
    const h = points(DAYS.map((_, i) => [{ reps: 15 + (i % 2), weight: 40 }, { reps: 12, weight: 40 }]));
    const flipped = h.map((s) => ({ ...s, sets: [...s.sets].reverse() })).reverse();
    expect(detectPlateau("x", flipped, { now })).toEqual(detectPlateau("x", h, { now }));
  });
});
