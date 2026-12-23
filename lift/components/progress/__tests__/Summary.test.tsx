// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import catalogueJson from "@/data/exercises.json";
import { allWorkouts } from "@/lib/history";
import { setTarget } from "@/lib/goals";
import { db } from "@/lib/offline/db";
import { createRoutine, getRoutine, updateRoutine } from "@/lib/routines";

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
const rows = (el: HTMLElement) => within(el).getAllByTestId("target-row").map((r) => r.textContent);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(CATALOGUE))));
  await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Weekly summary", () => {
  beforeEach(async () => {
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
    expect(totals).toHaveTextContent("2workouts ▲ 1");
    expect(totals).toHaveTextContent("2h 0mtime ▲ 1h 0m");
    expect(totals).toHaveTextContent("10,390kg ▲ 5,815");
    expect(totals).toHaveTextContent("Compared with the week before");
    expect(await card("Wins")).toHaveTextContent(/Record:Barbell Bench Press - Medium Grip\+2\.5 kgRecord:Barbell Squat\+5,120 kg totalUp on last time:Seated Cable Rows\+1 rep/);
    expect(await card("Primary muscles")).toHaveTextContent("Quads7,040 kg11/11 sets");
    expect(await card("Secondary muscles")).toHaveTextContent("Glutes3,520 kg5.5/11 sets");
    expect(screen.getByRole("img", { name: /^Muscles trained\. Primary: Quads, Chest, Back\. Secondary: / })).toBeInTheDocument();
  });

  it("shows each muscle's sets against its weekly target, black when met and grey when short", async () => {
    open();
    const primary = await card("Primary muscles");
    const bars = within(primary).getAllByTestId("sets-target");
    expect(bars.map((b) => b.textContent)).toEqual(["11/11 sets", "4/11 sets", "3/11 sets"]);
    expect(bars.map((b) => b.getAttribute("data-met"))).toEqual(["true", "false", "false"]);
    // Still biggest first, as before.
    expect(primary.textContent).toMatch(/Quads.*Chest.*Back/);
  });

  it("keeps plain set bars on the monthly summary", async () => {
    open("?view=month");
    const primary = await card("Primary muscles");
    expect(within(primary).queryByTestId("sets-target")).toBeNull();
    expect(primary).toHaveTextContent(/\d sets?/);
  });

  it("lists three missed muscles, then the rest, and opens Muscles Hit", async () => {
    await setTarget("Chest", 7);
    open();
    const missed = await card("Missed");
    expect(rows(missed)).toHaveLength(3);
    fireEvent.click(within(missed).getByRole("button", { name: "Show 12 more" }));
    expect(rows(missed)).toHaveLength(15);
    // 1 to 20 Dec: three weeks since the first workout.
    await waitFor(() => expect(rows(missed)).toContain("Chest3 weeks in a row4 of 7"));
    const hit = within(missed).getByRole("button", { name: /Muscles Hit/ });
    expect(hit).toHaveTextContent("Muscles Hit1");
    fireEvent.click(hit);
    expect(hit).toHaveAttribute("aria-expanded", "true");
    expect(rows(missed)[15]).toBe("Quads11 of 11");
    fireEvent.click(hit);
    expect(rows(missed)).toHaveLength(15);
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

  it("the running week says what is still to do and compares the same stretch of last week", async () => {
    await log(dec(21), { [BENCH]: [3, 8, 62.5] });
    open("?view=week&date=2026-12-21");
    const todo = await card("Still to do");
    expect(rows(todo)[0]).not.toContain("week");
    expect(screen.queryByRole("heading", { name: "Missed" })).toBeNull();
    expect(screen.getByText("Compared with this point last week")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Totals" })).toHaveTextContent("1workout same");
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
    await log(new Date(2026, 10, 10, 10), { [BENCH]: [3, 8, 60] });
    await log(dec(7), { [BENCH]: [11, 8, 65] });
    await log(dec(15), { [BENCH]: [3, 8, 65] });
  });

  it("shows the running month with averages over its finished weeks", async () => {
    open("?view=month&date=2026-12-01");
    expect(await screen.findByRole("heading", { name: "December 2026" })).toBeInTheDocument();
    expect(await card("Biggest wins")).toBeInTheDocument();
    expect(screen.queryByText("Strong month")).toBeNull();
    expect(within(await card("Biggest wins")).getAllByText("Record:")).toHaveLength(1);
    expect(screen.getByText("Compared with this point in November")).toBeInTheDocument();
    expect(await card("Biggest wins")).toHaveTextContent("+5 kg");
    expect(screen.queryByRole("list", { name: "Days trained" })).toBeNull();
    const t = await card("Muscle targets");
    expect(t).toHaveTextContent("Average sets a week");
    expect(rows(t)).toHaveLength(4);
    fireEvent.click(within(t).getByRole("button", { name: "Show 12 more" }));
    expect(rows(t)).toContain("ChestHit 1 of 3 weeks4.6 of 11");
  });

  it("waits for a full week early in the month", async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12));
    await log(new Date(2027, 0, 4, 10), { [BENCH]: [3, 8, 65] });
    open("?view=month&date=2027-01-01");
    expect(await card("Muscle targets")).toHaveTextContent("Shows after the first full week of the month.");
  });

  it("Past lists weeks and months with a workout and opens one", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Past" }));
    expect(await screen.findByRole("heading", { name: "Past summaries" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((l) => l.textContent)).toEqual(["14-20 Dec 20261 workout", "7-13 Dec 20261 workout, 1 record", "9-15 Nov 20261 workout"]);
    fireEvent.click(screen.getByRole("button", { name: "Months" }));
    expect(screen.getAllByRole("listitem").map((l) => l.textContent)).toEqual(["December 20262 workouts, 1 record", "November 20261 workout"]);
    fireEvent.click(screen.getByRole("button", { name: /November 2026/ }));
    expect(await screen.findByRole("heading", { name: "Monthly summary" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "November 2026" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Past" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(await screen.findByRole("heading", { name: "Monthly summary" })).toBeInTheDocument();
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
  const push = (reps = "8-12") => createRoutine({ name: "Push day", favorite: false, exercises: [{ exercise_id: PRESS, target_sets: 4, target_reps: reps }] });
  const target = async (id: string) => (await getRoutine(id))!.exercises[0].target_reps;

  it("Use in routine changes the routines, says so, and Undo puts them back", async () => {
    const id = await push();
    const other = await createRoutine({ name: "Upper", favorite: false, exercises: [{ exercise_id: PRESS, target_sets: 3, target_reps: "10" }] });
    await stall(PRESS, [3, 10, 40], id);
    open();
    const s = await card("Stalled lifts");
    expect(s).toHaveTextContent("Standing Military Press40 kg x 10, flat for 4 weeks");
    // The routine the lift was last done in gives the numbers; the weight is what the next workout will suggest.
    expect(s).toHaveTextContent("Try 4 x 5-8 at 42.5 kg");
    fireEvent.click(within(s).getByRole("button", { name: "Use in routine" }));
    const done = await within(s).findByRole("status");
    expect(done).toHaveTextContent("Routines updated");
    expect(done).toHaveTextContent("Push day now has 4 sets of 5-8");
    expect(done).toHaveTextContent("Upper now has 3 sets of 5-8");
    expect(done).toHaveTextContent("Your next workout suggests 42.5 kg.");
    expect([await target(id), await target(other)]).toEqual(["5-8", "5-8"]);
    fireEvent.click(within(s).getByRole("button", { name: "Undo" }));
    expect(await within(s).findByRole("button", { name: "Use in routine" })).toBeInTheDocument();
    expect([await target(id), await target(other)]).toEqual(["8-12", "10"]);
  });

  it("keeps Undo after coming back, until the routine is changed", async () => {
    const id = await push();
    await stall(PRESS, [3, 10, 40]);
    const { unmount } = open();
    fireEvent.click(await screen.findByRole("button", { name: "Use in routine" }));
    await screen.findByText("Routine updated");
    unmount();
    vi.setSystemTime(new Date(NOW.getTime() + 3600e3));
    const again = open();
    expect(await screen.findByRole("status")).toHaveTextContent("Routine updatedUndoPush day now has 4 sets of 5-8 for Standing Military Press. Your next workout suggests 42.5 kg.");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use in routine" }));
    await screen.findByText("Routine updated");
    again.unmount();

    // Changed by hand since: nothing to undo, and the same fix is not offered again.
    await updateRoutine(id, { exercises: [{ exercise_id: PRESS, target_sets: 4, target_reps: "6" }] });
    open();
    expect(await screen.findByText("Already changed: Work in 5-8 reps for 4 weeks.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Undo|Use in routine/ })).toBeNull();
  });

  it("never proposes more than 6 sets for a lift that is in no routine", async () => {
    await stall(SQUAT, [11, 8, 80]);
    open();
    await waitFor(async () => expect(await card("Stalled lifts")).toHaveTextContent("Try 6 x 5-8 at 85 kg"));
  });

  it("asks for reps when a short stall has no room for another set", async () => {
    // Six flat weeks of sessions: a 3 week stall, whose fix is one more set.
    const flat = async (sets: number) => {
      for (let i = 5; i >= 0; i--) await log(new Date(2026, 11, 19 - 7 * i, 9), { [PRESS]: [sets, 10, 40] });
    };
    await flat(6);
    const { unmount } = open();
    const s = await card("Stalled lifts");
    await waitFor(() => expect(s).toHaveTextContent("flat for 3 weeksAim for one more rep per set before adding weight."));
    unmount();
    await Promise.all([db.workouts.clear(), db.workout_exercises.clear(), db.sets.clear()]);
    await flat(4);
    open();
    await waitFor(async () => expect(await card("Stalled lifts")).toHaveTextContent("Try 5 x 8-12"));
  });

  it("gives the workout's own reason when it already moves the weight", async () => {
    await push();
    await stall(PRESS, [3, 7, 40]);
    open();
    expect(await screen.findByText("Missed 8 reps in 3 of the last 3 sessions. Drop to 37.5kg and rebuild.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use in routine" })).toBeNull();
  });

  it("without a routine or with suggestions off it shows the sets and reps only", async () => {
    await db.meta.put({ key: "settings", value: { suggestions: false } });
    await stall(PUSHUP, [3, 9, 0]);
    open();
    const s = await card("Stalled lifts");
    await waitFor(() => expect(s).toHaveTextContent("Pushups9 reps, flat for 4 weeksTry 3 x 12-20Not in any of your routines."));
    expect(within(s).queryByRole("button")).toBeNull();
  });

  it("a long stall starts a lighter week instead, with undo", async () => {
    for (let i = 9; i >= 0; i--) await log(new Date(2026, 11, 19 - 7 * i, 9), { [PRESS]: [3, 10, 40] });
    open();
    const s = await card("Stalled lifts");
    expect(s).toHaveTextContent("Try a lighter week at 25 kg");
    // Applied some time after the page was opened.
    vi.setSystemTime(new Date(NOW.getTime() + 600e3));
    fireEvent.click(within(s).getByRole("button", { name: "Start lighter week" }));
    expect(await within(s).findByRole("status")).toHaveTextContent("Lighter week startedUndoYour next workouts suggest about 25 kg for Standing Military Press for a week.");
    fireEvent.click(within(s).getByRole("button", { name: "Undo" }));
    expect(await within(s).findByRole("button", { name: "Start lighter week" })).toBeInTheDocument();
  });

  it("a past week shows a stall that is over without a fix, and hidden lifts stay hidden", async () => {
    await push();
    await stall(PRESS, [3, 10, 40]);
    await log(dec(21), { [PRESS]: [3, 10, 50] });
    const { unmount } = open("?date=2026-12-14");
    const s = await card("Stalled lifts");
    expect(s).toHaveTextContent("flat for 4 weeks");
    expect(within(s).queryByText(/^Try/)).toBeNull();
    unmount();
    await db.meta.put({ key: "plateau_dismissed", value: [PRESS] });
    open("?date=2026-12-14");
    await screen.findByRole("heading", { name: "Missed" });
    expect(screen.queryByRole("heading", { name: "Stalled lifts" })).toBeNull();
  });

  it("effort rising at the same weight shows the advice only", async () => {
    await push();
    for (const [d, rir] of [[5, 3], [12, 2], [19, 1]]) await log(dec(d), { [PRESS]: [3, 9, 40] }, { rir });
    open();
    const s = await card("Stalled lifts");
    expect(s).toHaveTextContent("40 kg x 9, getting harder");
    expect(within(s).queryByRole("button")).toBeNull();
  });

  it("says when the change could not be saved", async () => {
    await push();
    await stall(PRESS, [3, 10, 40]);
    open();
    const button = await screen.findByRole("button", { name: "Use in routine" });
    const spy = vi.spyOn(db.routine_exercises, "bulkPut").mockRejectedValue(new Error("full"));
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was changed.");
    spy.mockRestore();
    expect((await db.routine_exercises.toArray()).map((e) => e.target_reps)).toEqual(["8-12"]);
    expect(await db.meta.get("plateau_fix_applied")).toBeUndefined();
  });
});

describe("SummaryCard on Progress", () => {
  const renderCard = async () => render(<SummaryCard workouts={await allWorkouts()} weekStart={1} />);

  it("shows nothing before the first workout", async () => {
    const { container } = await renderCard();
    expect(container).toBeEmptyDOMElement();
  });

  it("links to both summaries, and New goes once the week was opened", async () => {
    await log(dec(7), { [SQUAT]: [3, 8, 80] });
    await log(dec(15), { [SQUAT]: [11, 8, 85] });
    const first = await renderCard();
    const link = screen.getByRole("link", { name: /Weekly summary/ });
    expect(link).toHaveAttribute("href", "/progress/summary");
    await waitFor(() => expect(link).toHaveTextContent("Weekly summaryNew14-20 Dec 2026"));
    expect(screen.getByRole("link", { name: /Monthly summary/ })).toHaveAttribute("href", "/progress/summary?view=month");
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
});
