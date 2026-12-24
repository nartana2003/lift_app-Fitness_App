// @vitest-environment jsdom
// The suggestion box of a stalled lift, and that it agrees with the Stalled lifts card on Progress.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import catalogueJson from "@/data/exercises.json";
import { db } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { restTimer } from "@/lib/restTimer";
import { saveSettings } from "@/lib/settings";
import { PLATEAU_APPLIED_KEY } from "@/lib/lighterWeek";
import { FATIGUE_ADVICE } from "@/lib/plateau";
import { PLATEAU_DISMISSED_KEY } from "@/lib/stallRule";
import type { MuscleLoad } from "@/lib/trainingLoad";
import { ExerciseCard } from "@/components/workout/ExerciseCard";
import { PlateauCard } from "@/components/progress/PlateauCard";

const all = catalogueJson as unknown as Exercise[];
const BENCH = all.find((e) => e.id === "Barbell_Bench_Press_-_Medium_Grip")!;
const PUSHUP = all.find((e) => e.id === "Pushups")!;
const ROPE = all.find((e) => e.id === "Rope_Jumping")!;

const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
/** The first 3-session window ends 31 days ago: 4 weeks when nothing improves. */
const DAYS = [45, 38, 31, 24, 17, 10, 3];
const ADVICE = "Try a different rep range, or swap in a close variation for a few weeks.";

type S = { reps: number; weight: number; rir?: number };
async function seed(ex: Exercise, set: S | ((i: number) => S), days = DAYS, target_reps: string | undefined = "8-12") {
  for (const [i, d] of days.entries()) {
    const s = typeof set === "function" ? set(i) : set;
    await db.workouts.put({ id: `w${i}`, started_at: ago(d), ended_at: ago(d), notes: null, routine_id: null });
    await db.workout_exercises.put({ id: `we${i}`, workout_id: `w${i}`, exercise_id: ex.id, position: 0 });
    await db.sets.bulkPut([1, 2, 3].map((n) => ({ id: `s${i}-${n}`, workout_exercise_id: `we${i}`, set_no: n, is_warmup: false, completed_at: ago(d), rir: null, ...s })));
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

function Workout({ info, load }: { info: Exercise; load?: MuscleLoad }) {
  const ex = useLiveQuery(() => db.active.get("active"), [])?.exercises[0];
  return ex ? <ExerciseCard ex={ex} info={info} onPr={() => {}} startOpen load={load} /> : null;
}

const useButton = () => screen.queryByRole("button", { name: /^(Use suggestion|Repeat last session)/ });
const applied = (rec: object) => db.meta.put({ key: PLATEAU_APPLIED_KEY, value: { [BENCH.id]: rec } });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  restTimer.stop();
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => new Response(String(u).endsWith("/exercises.json") ? JSON.stringify([BENCH, PUSHUP, ROPE]) : "{}")));
});
afterEach(() => vi.unstubAllGlobals());

describe("ExerciseCard: stalled lift", () => {
  it("4+ weeks: the box shows the stall and its advice, with no target and no Use, until a set is ticked", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    render(<Workout info={BENCH} />);
    expect(await screen.findByText("Stalled for 4 weeks")).toBeInTheDocument();
    expect(screen.getByText(ADVICE)).toBeInTheDocument();
    expect(useButton()).toBeNull();
    expect(screen.queryByText("Suggestion")).toBeNull();
    expect(screen.queryByText(/3×11/)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Complete set" })[0]);
    await waitFor(() => expect(screen.queryByText("Stalled for 4 weeks")).toBeNull());
    expect(screen.queryByText(ADVICE)).toBeNull();
    expect(useButton()).toBeNull();
  });

  it("never shows the usual suggestion first", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(document.body.textContent ?? ""));
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    render(<Workout info={BENCH} />);
    await screen.findByText("Stalled for 4 weeks");
    watch.disconnect();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((t) => t.includes("Suggestion"))).toEqual([]);
  });

  it("a high-volume hold shows the advice too, and leaves no hold line after a set", async () => {
    await seed(BENCH, { reps: 12, weight: 80 });
    render(<Workout info={BENCH} load={{ Chest: { thisWeek: 9, baseline: 4 } }} />);
    expect(await screen.findByText(ADVICE)).toBeInTheDocument();
    expect(screen.queryByText(/High chest volume/)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Complete set" })[0]);
    await waitFor(() => expect(screen.queryByText(ADVICE)).toBeNull());
    expect(screen.queryByText(/High chest volume/)).toBeNull();
  });

  it("the fatigue rule reads Getting harder", async () => {
    // Effort rises to 2 reps left at 80, which the suggestion still answers with the same weight.
    await seed(BENCH, (i) => ({ reps: 9, weight: 80, rir: 4 - i }), [14, 7, 1]);
    render(<Workout info={BENCH} />);
    expect(await screen.findByText("Getting harder")).toBeInTheDocument();
    expect(screen.getByText(FATIGUE_ADVICE)).toBeInTheDocument();
    expect(useButton()).toBeNull();
  });

  it("a lift without weight shows the reps advice", async () => {
    await seed(PUSHUP, { reps: 9, weight: 0 });
    render(<Workout info={PUSHUP} />);
    expect(await screen.findByText("Stalled for 4 weeks")).toBeInTheDocument();
    expect(screen.getByText("Try a harder variation, or a different rep range, for a few weeks.")).toBeInTheDocument();
  });

  it("a 3-week stall keeps the usual suggestion", async () => {
    await seed(BENCH, { reps: 10, weight: 80 }, [36, 31, 26, 14, 3]);
    render(<Workout info={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×11 @ 80kg" })).toBeInTheDocument();
    expect(screen.queryByText(/Stalled for/)).toBeNull();
  });

  it("keeps the usual suggestion when the lift is hidden on the card", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    await db.meta.put({ key: PLATEAU_DISMISSED_KEY, value: [BENCH.id] });
    render(<Workout info={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×11 @ 80kg" })).toBeInTheDocument();
  });

  it("keeps it while a fix is recent or running, and shows the stall again after that", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    await applied({ kind: "extra_set", headline: "x", applied_at: ago(27), until: ago(6) });
    render(<Workout info={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×11 @ 80kg" })).toBeInTheDocument();
    await applied({ kind: "rep_range", headline: "x", applied_at: ago(35), until: ago(-7) });
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×11 @ 80kg" })).toBeInTheDocument();
    await applied({ kind: "extra_set", headline: "x", applied_at: ago(29), until: ago(8) });
    expect(await screen.findByText("Stalled for 4 weeks")).toBeInTheDocument();
  });

  it("a running lighter week still wins", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    await applied({ kind: "deload", headline: "x", applied_at: ago(1), until: ago(-6), deload_percent: 60, deload_weight: 47.5 });
    render(<Workout info={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 47.5kg" })).toBeInTheDocument();
    expect(screen.queryByText(/Stalled for/)).toBeNull();
  });

  it("the second session of an easier week still counts from the usual reps", async () => {
    await seed(PUSHUP, (i) => ({ reps: i === DAYS.length - 1 ? 15 : 25, weight: 0 }));
    await db.meta.put({ key: PLATEAU_APPLIED_KEY, value: { [PUSHUP.id]: { kind: "deload", headline: "x", applied_at: ago(5), until: ago(-2), deload_percent: 60, deload_weight: null } } });
    render(<Workout info={PUSHUP} />);
    expect(await screen.findByRole("button", { name: /3×15/ })).toBeInTheDocument();
  });

  it("shows nothing with Suggestions off, and nothing for cardio", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    await saveSettings({ suggestions: false });
    const { unmount } = render(<Workout info={BENCH} />);
    await screen.findByText("Last time: 3×10 @ 80kg");
    await waitFor(() => expect(screen.queryByText(/Stalled for/)).toBeNull());
    unmount();
    await Promise.all(db.tables.map((t) => t.clear()));
    await seed(ROPE, { reps: 20, weight: 0 }, DAYS, "20 min");
    render(<Workout info={ROPE} />);
    await screen.findByText(/^Last time/);
    expect(screen.queryByText(/Stalled for/)).toBeNull();
  });
});

describe("the workout and the Stalled lifts card agree", () => {
  const Both = ({ info }: { info: Exercise }) => (
    <>
      <Workout info={info} />
      <PlateauCard />
    </>
  );

  it("same weight at 4+ weeks: the same advice in both", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    render(<Both info={BENCH} />);
    await waitFor(() => expect(screen.getAllByText(ADVICE)).toHaveLength(2));
  });

  it("missed reps: the workout drops the weight and the card says so", async () => {
    await seed(BENCH, { reps: 7, weight: 80 });
    render(<Both info={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 75kg" })).toBeInTheDocument();
    expect(await screen.findByText("Missed 8 reps in 3 of the last 3 sessions. Drop to 75kg and rebuild.")).toBeInTheDocument();
    expect(screen.queryByText(ADVICE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Get recommended fix" })).toBeNull();
  });
});

describe("ExerciseCard: a target set with Use on a summary", () => {
  const next = (set_at: string) => db.next_targets.put({ exercise_id: BENCH.id, target: { sets: 3, reps: 6, weight: 70, reason: "r", set_at }, updated_at: set_at });

  it("replaces the stall advice and the suggestion, and Use fills the sets with it", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    await next(new Date().toISOString());
    render(<Workout info={BENCH} />);
    fireEvent.click(await screen.findByRole("button", { name: "Use suggestion: 3×6 @ 70kg" }));
    expect(screen.queryByText("Stalled for 4 weeks")).toBeNull();
    await waitFor(async () => expect((await db.active.get("active"))!.exercises[0].sets.map((x) => [x.weight, x.reps])).toEqual([[70, 6], [70, 6], [70, 6]]));
  });

  it("a target synced in from another device while the card is open shows at once, and its synced clear removes it", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    render(<Workout info={BENCH} />);
    expect(await screen.findByText("Stalled for 4 weeks")).toBeInTheDocument();
    const at = new Date().toISOString();
    await next(at);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×6 @ 70kg" })).toBeInTheDocument();
    await db.next_targets.put({ exercise_id: BENCH.id, target: null, updated_at: new Date(Date.parse(at) + 1000).toISOString() });
    expect(await screen.findByText("Stalled for 4 weeks")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use suggestion: 3×6 @ 70kg" })).toBeNull();
  });

  it("is ignored once a session of the lift started after it was set", async () => {
    await seed(BENCH, { reps: 10, weight: 80 });
    await next(ago(5));
    render(<Workout info={BENCH} />);
    expect(await screen.findByText("Stalled for 4 weeks")).toBeInTheDocument();
    expect(useButton()).toBeNull();
  });
});
