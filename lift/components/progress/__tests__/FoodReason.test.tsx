// @vitest-environment jsdom
// What the food log says about a stalled lift: on the Stalled lifts card, in the summaries and in the workout.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import catalogueJson from "@/data/exercises.json";
import { PlateauCard } from "@/components/progress/PlateauCard";
import { StalledSection } from "@/components/progress/SummaryStalled";
import { ExerciseCard } from "@/components/workout/ExerciseCard";
import type { Exercise } from "@/lib/exercises";
import { lastDays } from "@/lib/food/day";
import { saveFoodSettings, saveMeal } from "@/lib/food/log";
import { allWorkouts } from "@/lib/history";
import { PLATEAU_APPLIED_KEY } from "@/lib/lighterWeek";
import { db } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";
import { FATIGUE_ADVICE } from "@/lib/plateau";

const all = catalogueJson as unknown as Exercise[];
const BENCH = all.find((e) => e.id === "Barbell_Bench_Press_-_Medium_Grip")!;
const PUSHUP = all.find((e) => e.id === "Pushups")!;
const ADVICE = "Try a different rep range, or swap in a close variation for a few weeks.";
const LOW = "Low protein might be why. You averaged 70 g a day. Try eating closer to 120 g for 2 weeks before changing your workout.";
const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
const past = lastDays(dayKey(new Date()), 29).slice(0, -1);

/** Seven sessions, flat for 4 weeks. */
async function stall(ex: Exercise, reps: number, weight: number, { days = [45, 38, 31, 24, 17, 10, 3], rir = () => null }: { days?: number[]; rir?: (i: number) => number | null } = {}) {
  for (const [i, d] of days.entries()) {
    const w = `${ex.id}${i}`;
    await db.workouts.put({ id: w, started_at: ago(d), ended_at: ago(d), notes: null, routine_id: null });
    await db.workout_exercises.put({ id: `${w}e`, workout_id: w, exercise_id: ex.id, position: 0 });
    await db.sets.bulkPut([1, 2, 3].map((n) => ({ id: `${w}s${n}`, workout_exercise_id: `${w}e`, set_no: n, is_warmup: false, completed_at: ago(d), rir: rir(i), reps, weight })));
  }
}
async function eat(days: number, protein: number) {
  await saveFoodSettings({ kcal_goal: 2000, protein_goal: 120 });
  for (const date of past.slice(0, days))
    await saveMeal({ date, eaten_at: `${date}T12:00:00.000Z`, name: "All food", serves: 1, source: "manual", ingredients: [{ food_id: "own", name: "All food", grams: 100, unit: "g", amount: 100, rough: false, per100: { kcal: 2000, protein } }] });
}
const show = () => screen.queryByRole("button", { name: "Show workout changes" });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => new Response(String(u).endsWith("/exercises.json") ? JSON.stringify([BENCH, PUSHUP]) : "{}")));
});
afterEach(() => vi.unstubAllGlobals());

describe("Stalled lifts card", () => {
  it("low protein comes first, with the workout advice one tap away", async () => {
    await stall(BENCH, 10, 80);
    await eat(22, 70);
    render(<PlateauCard />);
    expect(await screen.findByText("Low protein might be why")).toBeInTheDocument();
    expect(screen.getByText("22 full days logged in the last 4 weeks")).toBeInTheDocument();
    expect(screen.getByText("Try eating closer to 120 g for 2 weeks before changing your workout.")).toBeInTheDocument();
    expect(screen.queryByText(ADVICE)).toBeNull();
    fireEvent.click(show()!);
    expect(screen.getByText(ADVICE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Get recommended fix" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide workout changes" }));
    expect(screen.queryByText(ADVICE)).toBeNull();
  });

  it("says when food is fine, and keeps the advice", async () => {
    await stall(BENCH, 10, 80);
    await eat(20, 120);
    render(<PlateauCard />);
    expect(await screen.findByText("You are eating enough, so food is probably not why.")).toBeInTheDocument();
    expect(screen.getByText(ADVICE)).toBeInTheDocument();
    expect(show()).toBeNull();
  });

  it("with few days logged, says how many and does not guess", async () => {
    await stall(BENCH, 10, 80);
    await eat(1, 20);
    render(<PlateauCard />);
    expect(await screen.findByText("1 full day of food logged in the last 4 weeks. Log 14 and Lift can check if food is part of it.")).toBeInTheDocument();
    expect(screen.getByText(ADVICE)).toBeInTheDocument();
  });

  it("without any food logged, the card is as before", async () => {
    await stall(BENCH, 10, 80);
    render(<PlateauCard />);
    expect(await screen.findByText(ADVICE)).toBeInTheDocument();
    expect(screen.queryByText(/food|protein/i)).toBeNull();
  });

  it("with two stalled lifts, food is said once", async () => {
    await stall(BENCH, 10, 80);
    await stall(PUSHUP, 9, 0);
    await eat(22, 70);
    render(<PlateauCard />);
    expect(await screen.findAllByText("Low protein might be why")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Show workout changes" })).toHaveLength(2);
  });

  it.each([
    ["a lighter weight", () => stall(BENCH, 7, 80), /Drop to 75kg/],
    ["a lighter week", () => stall(BENCH, 10, 80, { days: [14, 7, 1], rir: (i) => 3 - i }), FATIGUE_ADVICE],
    ["a fix already applied", async () => {
      await stall(BENCH, 10, 80);
      await db.meta.put({ key: PLATEAU_APPLIED_KEY, value: { [BENCH.id]: { kind: "rep_range", headline: "Work in 5-8 reps", applied_at: ago(2), until: ago(-20) } } });
    }, ADVICE],
  ] as const)("%s stays in view next to low protein", async (_name, seed, advice) => {
    await seed();
    await eat(22, 70);
    render(<PlateauCard />);
    expect(await screen.findByText("Try eating closer to 120 g a day too.")).toBeInTheDocument();
    expect(screen.getByText(advice)).toBeInTheDocument();
    expect(show()).toBeNull();
  });
});

describe("the same message elsewhere", () => {
  function Summary() {
    const workouts = useLiveQuery(() => allWorkouts(), []);
    const now = new Date();
    return workouts ? <StalledSection workouts={workouts} weekStart={1} at={now} now={now} /> : null;
  }
  function Workout() {
    const ex = useLiveQuery(() => db.active.get("active"), [])?.exercises[0];
    return ex ? <ExerciseCard ex={ex} info={BENCH} onPr={() => {}} startOpen /> : null;
  }
  const live = () =>
    db.active.put({ key: "active", id: "live", started_at: new Date().toISOString(), routine_id: null, name: null, exercises: [{ id: "card", exercise_id: BENCH.id, target_reps: "8-12", sets: [{ id: "a", reps: "", weight: "", is_warmup: false, rir: null, done: false }] }] });

  it("in the summaries", async () => {
    await stall(BENCH, 10, 80);
    await eat(22, 70);
    render(<Summary />);
    expect(await screen.findByText(LOW)).toBeInTheDocument();
    expect(screen.queryByText(ADVICE)).toBeNull();
  });

  it("in the workout", async () => {
    await stall(BENCH, 10, 80);
    await eat(22, 70);
    await live();
    render(<Workout />);
    expect(await screen.findByText(LOW)).toBeInTheDocument();
    expect(screen.getByText("Stalled for 4 weeks")).toBeInTheDocument();
  });

  it("the workout keeps its advice when food is fine", async () => {
    await stall(BENCH, 10, 80);
    await eat(22, 120);
    await live();
    render(<Workout />);
    await waitFor(() => expect(screen.getByText(ADVICE)).toBeInTheDocument());
  });
});
