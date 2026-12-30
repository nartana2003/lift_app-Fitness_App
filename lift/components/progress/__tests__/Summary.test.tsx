// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import catalogueJson from "@/data/exercises.json";
import { allWorkouts } from "@/lib/history";
import { setTarget } from "@/lib/goals";
import { MUSCLE_GROUPS } from "@/lib/muscles";
import { nextTargetMap } from "@/lib/nextTarget";
import { db } from "@/lib/offline/db";
import { createRoutine, getRoutine } from "@/lib/routines";

// The address drives the page: follow the history API, as Next.js does.
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    const q = useSyncExternalStore(
      (on) => {
        window.addEventListener("test:url", on);
        return () => window.removeEventListener("test:url", on);
      },
      () => window.location.search,
    );
    return new URLSearchParams(q);
  },
}));
for (const m of ["pushState", "replaceState"] as const) {
  const real = window.history[m].bind(window.history);
  window.history[m] = (...a) => {
    real(...a);
    window.dispatchEvent(new Event("test:url"));
  };
}

import SummaryPage from "@/app/(tabs)/progress/summary/page";
import { WeeklyGoalsCard } from "@/components/goals/WeeklyGoalsCard";
import { SummaryCard } from "@/components/progress/SummaryCard";

const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const SQUAT = "Barbell_Squat";
const ROW = "Seated_Cable_Rows";
const PRESS = "Standing_Military_Press";
const PUSHUP = "Pushups";
const CATALOGUE = (catalogueJson as { id: string }[]).filter((e) => [BENCH, SQUAT, ROW, PRESS, PUSHUP].includes(e.id));

// "Today" is Tuesday 22 Dec 2026 (local); the last finished week is 14 to 20 Dec.
const NOW = new Date(2026, 11, 22, 12);
const dec = (d: number) => new Date(2026, 11, d, 10);

let n = 0;
async function log(at: Date, ex: Record<string, [sets: number, reps: number, weight: number]>, extra: { routine_id?: string; rir?: number } = {}) {
  const id = `w${n++}`;
  await db.workouts.put({ id, started_at: at.toISOString(), ended_at: new Date(at.getTime() + 3600e3).toISOString(), notes: null, routine_id: extra.routine_id ?? null });
  for (const [i, [exercise_id, [count, reps, weight]]] of Object.entries(ex).entries()) {
    await db.workout_exercises.put({ id: `${id}-${i}`, workout_id: id, exercise_id, position: i });
    for (let s = 1; s <= count; s++)
      await db.sets.put({ id: `${id}-${i}-${s}`, workout_exercise_id: `${id}-${i}`, set_no: s, reps, weight, is_warmup: false, rir: extra.rir ?? null, completed_at: at.toISOString() });
  }
}
/** Seven weekly sessions up to 19 Dec with nothing improving: a 4 week stall. */
const stall = async (id: string, set: [number, number, number], routine_id?: string) => {
  for (let i = 6; i >= 0; i--) await log(new Date(2026, 11, 19 - 7 * i, 9), { [id]: set }, { routine_id });
};

const open = (query = "") => {
  window.history.replaceState(null, "", `/progress/summary${query}`);
  return render(<SummaryPage />);
};
const card = async (title: string) => (await screen.findByRole("heading", { name: title })).closest("section")!;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(CATALOGUE))));
  await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The user's routine: its exercises' primary muscles are the Primary group, every other muscle is Secondary. */
const seedRoutine = () => createRoutine({ name: "All", favorite: false, exercises: [BENCH, ROW, SQUAT].map((exercise_id) => ({ exercise_id, target_sets: 3, target_reps: "8-12" })) });

describe("Weekly summary", () => {
  beforeEach(async () => {
    await seedRoutine();
    await log(dec(7), { [BENCH]: [3, 8, 60], [ROW]: [3, 9, 45], [SQUAT]: [3, 8, 80] });
    await log(dec(1), { [ROW]: [3, 12, 50] });
    await log(dec(14), { [BENCH]: [4, 8, 62.5], [ROW]: [3, 10, 45] });
    await log(dec(16), { [SQUAT]: [11, 8, 80] });
  });

  it("opens the last finished week: days, totals, wins and muscle lists", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "14-20 Dec 2026" })).toBeInTheDocument();
    const days = screen.getByRole("list", { name: "Days trained" });
    expect(within(days).getAllByRole("listitem").map((d) => d.getAttribute("aria-label"))).toEqual([
      "Monday: trained", "Tuesday: no workout", "Wednesday: trained", "Thursday: no workout", "Friday: no workout", "Saturday: no workout", "Sunday: no workout",
    ]);
    expect(await card("Wins")).toBeInTheDocument();
    expect(screen.queryByText("You got stronger")).toBeNull();
    const totals = screen.getByRole("region", { name: "Totals" });
    expect(totals).toHaveTextContent("2workouts▲ 1");
    expect(totals).toHaveTextContent("2h 0mtime▲ 1h 0m");
    expect(totals).toHaveTextContent("10,390kg▲ 5,815");
    expect(totals).toHaveTextContent("Compared with the week before");
    expect(await card("Wins")).toHaveTextContent(/Record:Barbell Bench Press - Medium Grip\+2\.5 kgRecord:Barbell Squat\+5,120 kg totalUp on last time:Seated Cable Rows\+1 rep/);
    expect(await card("Primary muscles")).toHaveTextContent("Quads7,040 kg11/11 sets");
    expect(await card("Secondary muscles")).toHaveTextContent("GlutesTarget not met3,520 kg5.5/11 sets");
    expect(screen.getByRole("img", { name: /^Muscles trained\. Primary: Chest, Back, Quads\. Secondary: / })).toBeInTheDocument();
    // Only trained muscles are on the body map.
    expect(screen.queryByRole("img", { name: /^Muscles trained.*Neck/ })).toBeNull();
  });

  it("explains the muscle lists in a tooltip and marks muscles under target", async () => {
    open();
    const primary = await card("Primary muscles");
    fireEvent.click(within(primary).getByRole("button", { name: "About Primary muscles" }));
    expect(within(primary).getByRole("note")).toHaveTextContent("your weekly goal");
    expect(within(primary).getAllByText("Target not met").length).toBeGreaterThan(0);
    expect(within(primary).getAllByText("Target not met")[0]).toHaveClass("rounded-full", "bg-accent", "text-accent-ink");
  });

  it("shows each muscle's sets against its weekly target, black when met and grey when short", async () => {
    open();
    const primary = await card("Primary muscles");
    const bars = within(primary).getAllByTestId("sets-target");
    expect(bars.map((b) => b.textContent)).toEqual(["4/11 sets", "3/11 sets", "11/11 sets"]);
    expect(bars.map((b) => b.getAttribute("data-met"))).toEqual(["false", "false", "true"]);
    // The fixed muscle order, not the most volume first.
    expect(primary.textContent).toMatch(/Chest.*Back.*Quads/);
  });

  it("groups muscles by the routines' exercises, the same in the week and the month", async () => {
    open();
    const week = await card("Primary muscles");
    expect(week).not.toHaveTextContent("Glutes");
    expect(await card("Secondary muscles")).toHaveTextContent("Glutes");
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    await screen.findByRole("heading", { name: "December 2026" });
    expect(await card("Primary muscles")).not.toHaveTextContent("Glutes");
    expect(await card("Secondary muscles")).toHaveTextContent("Glutes");
  });

  /** Muscle names under a heading's list, in the order shown. */
  const order = (root: HTMLElement) => within(root).getAllByText((t) => (MUSCLE_GROUPS as readonly string[]).includes(t)).map((e) => e.textContent);

  it("lists the same muscles in the same order as the goals card, untrained and zero-goal ones too, in the week and the month", async () => {
    await setTarget("Quads", 0);
    await setTarget("Neck", 0);
    const goals = render(<WeeklyGoalsCard workouts={await allWorkouts()} />);
    const primary = order(await screen.findByRole("list", { name: "Primary muscles" }));
    const secondary = order(await screen.findByRole("list", { name: "Secondary muscles" }));
    expect([...primary, ...secondary].sort()).toEqual([...MUSCLE_GROUPS].sort());
    goals.unmount();

    for (const query of ["?view=week&date=2026-12-14", "?view=month&date=2026-12-01"]) {
      const summary = open(query);
      expect(order(await card("Primary muscles"))).toEqual(primary);
      expect(order(await card("Secondary muscles"))).toEqual(secondary);
      summary.unmount();
    }
  });

  it("shows an untrained muscle at 0 sets, and a zero-goal one with its sets only", async () => {
    await setTarget("Quads", 0);
    await setTarget("Neck", 0);
    open();
    const primary = await card("Primary muscles");
    await waitFor(() => expect(primary).toHaveTextContent("Quads7,040 kg11 sets"));
    expect(within(primary).getAllByTestId("sets-target")).toHaveLength(2);
    const secondary = await card("Secondary muscles");
    expect(secondary).toHaveTextContent("CalvesTarget not met");
    expect(secondary).toHaveTextContent("Neck0 sets");
  });

  /** The All, Met and Not met buttons, as shown. */
  const filter = async () => within(await screen.findByRole("group", { name: "Show muscles" })).getAllByRole("button").map((b) => b.textContent);
  const pickFilter = (name: RegExp) => fireEvent.click(within(screen.getByRole("group", { name: "Show muscles" })).getByRole("button", { name }));

  it("filters the lists to the muscles whose target was met or not, opening on All", async () => {
    await setTarget("Neck", 0);
    open();
    // Neck has no goal: it is under All only.
    await waitFor(async () => expect(await filter()).toEqual(["All 16", "Met 1", "Not met 14"]));
    expect(screen.getByRole("button", { name: "All 16" })).toHaveAttribute("aria-pressed", "true");
    expect(await card("Secondary muscles")).toHaveTextContent("Neck0 sets");
    const bench = "2,000 kg4/11 sets";
    expect(await card("Primary muscles")).toHaveTextContent(`ChestTarget not met${bench}`);
    const width = () => (screen.getByText("2,000 kg").previousElementSibling as HTMLElement).style.width;
    const before = width();

    pickFilter(/^Not met/);
    expect(screen.getByRole("button", { name: "Not met 14" })).toHaveAttribute("aria-pressed", "true");
    expect(order(await card("Primary muscles"))).toEqual(["Chest", "Back"]);
    expect(order(await card("Secondary muscles"))).toHaveLength(12);
    expect(screen.queryByText("Neck")).toBeNull();
    // The label would only repeat the filter, and the bars keep their scale.
    expect(screen.queryByText("Target not met")).toBeNull();
    expect(await card("Primary muscles")).toHaveTextContent(`Chest${bench}`);
    expect(width()).toBe(before);

    pickFilter(/^Met/);
    expect(order(await card("Primary muscles"))).toEqual(["Quads"]);
    expect(screen.queryByRole("heading", { name: "Secondary muscles" })).toBeNull();

    pickFilter(/^All/);
    expect(order(await card("Secondary muscles"))).toContain("Neck");
    expect(screen.getAllByText("Target not met")).toHaveLength(14);
  });

  it("keeps the filter when moving to the month, and says so when no target was met", async () => {
    open("?view=week&date=2026-12-07");
    await waitFor(async () => expect(await filter()).toEqual(["All 16", "Met 0", "Not met 16"]));
    pickFilter(/^Met/);
    expect(screen.getByText("No targets met this week.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Primary muscles" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    // December is running.
    expect(await screen.findByText("No targets met yet this month.")).toBeInTheDocument();
    expect(await filter()).toEqual(["All 16", "Met 0", "Not met 16"]);
  });

  it("says when every target was met, and has no filter without any target", async () => {
    for (const m of MUSCLE_GROUPS) await setTarget(m, m === "Quads" ? 5 : 0);
    const view = open();
    await waitFor(async () => expect(await filter()).toEqual(["All 16", "Met 1", "Not met 0"]));
    pickFilter(/^Not met/);
    expect(screen.getByText("All targets met this week.")).toBeInTheDocument();
    view.unmount();

    await setTarget("Quads", 0);
    open();
    await waitFor(() => expect(screen.queryByTestId("sets-target")).toBeNull());
    expect(order(await card("Secondary muscles"))).toContain("Neck");
    expect(screen.queryByRole("group", { name: "Show muscles" })).toBeNull();
  });

  it("has no Missed or Muscles Hit lists; the cards carry each target", async () => {
    await setTarget("Chest", 7);
    open();
    const primary = await card("Primary muscles");
    await waitFor(() => expect(primary.textContent).toContain("ChestTarget not met2,000 kg4/7 sets"));
    for (const name of ["Missed", "Still to do", "Every muscle hit"]) expect(screen.queryByRole("heading", { name })).toBeNull();
    expect(screen.queryByRole("button", { name: /Muscles Hit/ })).toBeNull();
  });

  it("moves with the arrows between the first week and this one", async () => {
    open();
    await screen.findByRole("heading", { name: "14-20 Dec 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    expect(await screen.findByRole("heading", { name: "21-27 Dec 2026" })).toBeInTheDocument();
    expect(screen.getByText("No workouts yet this week.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next week" })).toBeDisabled();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(await screen.findByRole("heading", { name: "30 Nov - 6 Dec 2026" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous week" })).toBeDisabled();
    // The first week has nothing to compare with, and nothing to beat.
    expect(screen.queryByText(/Compared with/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Wins" })).toBeNull();
  });

  it("the running week compares with the same stretch of last week", async () => {
    await log(dec(21), { [BENCH]: [3, 8, 62.5] });
    open("?view=week&date=2026-12-21");
    await card("Primary muscles");
    expect(screen.queryByRole("heading", { name: "Still to do" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Missed" })).toBeNull();
    expect(screen.getByText("Compared with this point last week")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Totals" })).toHaveTextContent("1workoutsame");
  });

  it("follows the week start and unit settings", async () => {
    await db.meta.put({ key: "settings", value: { unit: "lb", weekStart: 0 } });
    open("?date=2026-12-16");
    expect(await screen.findByRole("heading", { name: "13-19 Dec 2026" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")[0]).toHaveAccessibleName("Sunday: no workout");
    const wins = await card("Wins");
    await waitFor(() => expect(wins).toHaveTextContent("+5.5 lb"));
    expect(screen.queryByText(/\d kg/)).toBeNull();
  });

  it("a workout added later updates the summary", async () => {
    open();
    const wins = await card("Wins");
    expect(within(wins).getAllByText("Record:")).toHaveLength(2);
    await act(() => log(dec(18), { [ROW]: [3, 10, 60] }));
    await waitFor(() => expect(within(wins).getAllByText("Record:")).toHaveLength(3));
  });
});

describe("Monthly summary and Past", () => {
  beforeEach(async () => {
    await seedRoutine();
    await log(new Date(2026, 10, 10, 10), { [BENCH]: [3, 8, 60] });
    await log(dec(7), { [BENCH]: [11, 8, 65] });
    await log(dec(15), { [BENCH]: [3, 8, 65] });
  });

  it("shows the running month with averages over its finished weeks", async () => {
    open("?view=month&date=2026-12-01");
    expect(await screen.findByRole("heading", { name: "December 2026" })).toBeInTheDocument();
    expect(await card("Wins")).toBeInTheDocument();
    expect(screen.queryByText("Strong month")).toBeNull();
    expect(within(await card("Wins")).getAllByText("Record:")).toHaveLength(1);
    expect(screen.getByText("Compared with this point in November")).toBeInTheDocument();
    expect(await card("Wins")).toHaveTextContent("+5 kg");
    expect(screen.queryByRole("list", { name: "Days trained" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Muscle targets" })).toBeNull();
    // The month's sets against the weekly target scaled to the month (11 x 31 / 7 = 49).
    const primary = await card("Primary muscles");
    expect(within(primary).getAllByTestId("sets-target").map((b) => b.textContent)).toContain("14/49 sets");
    expect(primary).toHaveTextContent("Target not met");
  });

  it("switches between week and month in the screen", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "14-20 Dec 2026" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    // The month shown first is the last finished one.
    expect(await screen.findByRole("heading", { name: "November 2026" })).toBeInTheDocument();
    expect(window.location.search).toBe("?view=month");
    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    expect(await screen.findByRole("heading", { name: "14-20 Dec 2026" })).toBeInTheDocument();
  });

  it("Past lists weeks and months with a workout and opens one", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Past" }));
    expect(await screen.findByRole("heading", { name: "Past summaries" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((l) => l.textContent)).toEqual(["14-20 Dec 20261 workout", "7-13 Dec 20261 workout, 1 record", "9-15 Nov 20261 workout"]);
    fireEvent.click(screen.getByRole("button", { name: "Months" }));
    expect(screen.getAllByRole("listitem").map((l) => l.textContent)).toEqual(["December 20262 workouts, 1 record", "November 20261 workout"]);
    fireEvent.click(screen.getByRole("button", { name: /November 2026/ }));
    expect(await screen.findByRole("heading", { name: "Summary" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "November 2026" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Past" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(await screen.findByRole("heading", { name: "Summary" })).toBeInTheDocument();
  });

  it("with no workouts at all there is only a short line", async () => {
    await db.workouts.clear();
    open("?view=month&past=1");
    expect(await screen.findByText("No workouts yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("No workouts yet this month.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous month" })).toBeDisabled();
  });
});

describe("Stalled lifts on the summary", () => {
  const push = () => createRoutine({ name: "Push day", favorite: false, exercises: [{ exercise_id: PRESS, target_sets: 4, target_reps: "8-12" }] });
  const targets = async () => (await nextTargetMap()) as Record<string, { sets: number; reps: number; weight: number }>;

  it("shows the workout's suggestion, and Use keeps it for the next workout without touching the routine", async () => {
    const id = await push();
    await stall(PRESS, [3, 7, 40], id);
    open();
    const s = await card("Stalled lifts");
    expect(s).toHaveTextContent("Standing Military Press40 kg x 7, flat for 4 weeks");
    // Reps missed three times: the workout drops the weight, and the summary says the same.
    await waitFor(() => expect(s).toHaveTextContent("Suggestion3×8 @ 37.5kg"));
    fireEvent.click(within(s).getByRole("button", { name: "Use for next workout: 3×8 @ 37.5kg" }));
    const done = await within(s).findByRole("status");
    expect(done).toHaveTextContent("Set for your next workoutUndoYour next workout with Standing Military Press starts at 3×8 @ 37.5kg.");
    expect((await targets())?.[PRESS]).toMatchObject({ sets: 3, reps: 8, weight: 37.5 });
    expect((await getRoutine(id))!.exercises[0]).toMatchObject({ target_sets: 4, target_reps: "8-12" });
    fireEvent.click(within(s).getByRole("button", { name: "Undo" }));
    expect(await within(s).findByRole("button", { name: /^Use for next workout/ })).toBeInTheDocument();
    expect((await targets())?.[PRESS]).toBeUndefined();
  });

  it("a lift in no routine gets Use too; it stays after coming back and goes once the lift is logged again", async () => {
    await stall(SQUAT, [4, 7, 80]);
    const { unmount } = open();
    fireEvent.click(await screen.findByRole("button", { name: "Use for next workout: 4×8 @ 75kg" }));
    await screen.findByText("Set for your next workout");
    unmount();
    vi.setSystemTime(new Date(NOW.getTime() + 3600e3));
    const again = open();
    expect(await screen.findByRole("status")).toHaveTextContent("starts at 4×8 @ 75kg.");
    again.unmount();
    // Logged on another device and pulled here: the target is stale.
    vi.setSystemTime(new Date(NOW.getTime() + 3 * 3600e3));
    await log(new Date(NOW.getTime() + 2 * 3600e3), { [SQUAT]: [4, 8, 75] });
    open();
    await screen.findByRole("heading", { name: "Stalled lifts" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a 3 week stall shows the plain suggestion, as the workout does", async () => {
    for (let i = 5; i >= 0; i--) await log(new Date(2026, 11, 19 - 7 * i, 9), { [PRESS]: [4, 10, 40] });
    open();
    const s = await card("Stalled lifts");
    await waitFor(() => expect(s).toHaveTextContent("flat for 3 weeksSuggestion4×11 @ 40kg"));
    expect(within(s).getByRole("button", { name: "Use for next workout: 4×11 @ 40kg" })).toBeInTheDocument();
  });

  it("a longer stall where the workout shows the stall advice offers no Use", async () => {
    await push();
    await stall(PRESS, [3, 10, 40]);
    open();
    const s = await card("Stalled lifts");
    await waitFor(() => expect(s).toHaveTextContent("flat for 4 weeksTry a different rep range, or swap in a close variation for a few weeks."));
    expect(within(s).queryByRole("button")).toBeNull();
    expect(s).not.toHaveTextContent("Suggestion");
  });

  it("with suggestions off the workout shows none, so neither does the summary", async () => {
    await db.meta.put({ key: "settings", value: { suggestions: false } });
    await stall(PUSHUP, [3, 9, 0]);
    open();
    const s = await card("Stalled lifts");
    await waitFor(() => expect(s).toHaveTextContent("Pushups9 reps, flat for 4 weeks"));
    expect(s).not.toHaveTextContent("Suggestion");
    expect(within(s).queryByRole("button")).toBeNull();
  });

  it("a running lighter week shows the lighter suggestion, as the workout does", async () => {
    await push();
    for (let i = 9; i >= 0; i--) await log(new Date(2026, 11, 19 - 7 * i, 9), { [PRESS]: [3, 10, 40] });
    const day = 864e5;
    await db.meta.put({
      key: "plateau_fix_applied",
      value: { [PRESS]: { kind: "deload", headline: "Lighter week", applied_at: new Date(NOW.getTime() - day).toISOString(), until: new Date(NOW.getTime() + 6 * day).toISOString(), deload_percent: 60, deload_weight: 25 } },
    });
    open();
    const s = await card("Stalled lifts");
    await waitFor(() => expect(s).toHaveTextContent("Suggestion3×8 @ 25kg"));
  });

  it("a past week shows a stall that is over without a suggestion, and hidden lifts stay hidden", async () => {
    await push();
    await stall(PRESS, [3, 7, 40]);
    await log(dec(21), { [PRESS]: [3, 10, 50] });
    const { unmount } = open("?date=2026-12-14");
    const s = await card("Stalled lifts");
    expect(s).toHaveTextContent("flat for 4 weeks");
    expect(s).not.toHaveTextContent("Suggestion");
    expect(within(s).queryByRole("button")).toBeNull();
    unmount();
    await db.meta.put({ key: "plateau_dismissed", value: [PRESS] });
    open("?date=2026-12-14");
    await screen.findByRole("heading", { name: "Primary muscles" });
    expect(screen.queryByRole("heading", { name: "Stalled lifts" })).toBeNull();
  });

  it("effort rising at the same weight: the workout eases the weight, and so does the summary", async () => {
    await push();
    for (const [d, rir] of [[5, 3], [12, 2], [19, 1]]) await log(dec(d), { [PRESS]: [3, 9, 40] }, { rir });
    open();
    const s = await card("Stalled lifts");
    expect(s).toHaveTextContent("40 kg x 9, getting harder");
    // Estimated strength fell three sessions in a row, so the workout drops the weight instead of the advice.
    await waitFor(() => expect(s).toHaveTextContent("Suggestion3×8 @ 37.5kg"));
    expect(s).not.toHaveTextContent("The same weight is getting harder");
  });

  it("says when Use could not be saved", async () => {
    await push();
    await stall(PRESS, [3, 7, 40]);
    open();
    const button = await screen.findByRole("button", { name: /^Use for next workout/ });
    const spy = vi.spyOn(db.next_targets, "put").mockRejectedValue(new Error("full"));
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was changed.");
    spy.mockRestore();
    expect(await targets()).toEqual({});
    // Nothing was queued for upload either.
    expect(await db.outbox.filter((o) => o.table === "next_targets").count()).toBe(0);
    expect(screen.getByRole("button", { name: /^Use for next workout/ })).toBeEnabled();
  });
});

describe("SummaryCard on Progress", () => {
  const renderCard = async () => render(<SummaryCard workouts={await allWorkouts()} weekStart={1} />);

  it("shows nothing before the first workout", async () => {
    const { container } = await renderCard();
    expect(container).toBeEmptyDOMElement();
  });

  it("is one strip that links to the summary, and New goes once the week was opened", async () => {
    await log(dec(7), { [SQUAT]: [3, 8, 80] });
    await log(dec(15), { [SQUAT]: [11, 8, 85] });
    const first = await renderCard();
    const link = screen.getByRole("link", { name: /Summary/ });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(link).toHaveAttribute("href", "/progress/summary?view=week");
    await waitFor(() => expect(link).toHaveTextContent("SummaryNew14-20 Dec 2026"));
    first.unmount();

    // An older week does not count as reading the new one.
    const old = open("?date=2026-12-07");
    await screen.findByText("7-13 Dec 2026");
    expect(await db.meta.get("summary_seen")).toBeUndefined();
    old.unmount();
    open();
    await waitFor(async () => expect((await db.meta.get("summary_seen"))?.value).toBe("2026-12-14"));
    await renderCard();
    await waitFor(() => expect(screen.queryByText("New")).toBeNull());
  });

  it("shows the month once the month was the last one opened", async () => {
    await log(dec(15), { [SQUAT]: [11, 8, 85] });
    localStorage.removeItem("lift.summaryKind");
    open("?view=month");
    await screen.findByRole("heading", { name: "December 2026" });
    await waitFor(() => expect(localStorage.getItem("lift.summaryKind")).toBe("month"));
    await renderCard();
    const link = screen.getByRole("link", { name: /Summary/ });
    await waitFor(() => expect(link).toHaveAttribute("href", "/progress/summary?view=month"));
    expect(link).toHaveTextContent("December 2026");
    expect(screen.queryByText("New")).toBeNull();
    localStorage.removeItem("lift.summaryKind");
  });
});
