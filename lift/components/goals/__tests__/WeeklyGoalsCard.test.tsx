// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { createRoutine, getRoutine, listRoutines } from "@/lib/routines";
import { clearDay, getDay, planDay } from "@/lib/planner";
import { finishWorkout, getActive, removeExercise, removeSet, startWorkout, swapExercise, toggleSetDone, updateSet } from "@/lib/workout";
import { saveGoals } from "@/lib/goals";
import type { WorkoutLite } from "@/lib/progress";
import type { Exercise } from "@/lib/exercises";
import { MUSCLE_GROUPS } from "@/lib/muscles";
import { MAX_ADDED_SETS_FREE_DAY, usedByDay } from "@/lib/catchUp";
import { savePlan, saveSwap } from "@/lib/catchUpWeek";

const { CATALOGUE } = vi.hoisted(() => {
  const ex = (id: string, name: string, muscle: string) => ({
    id,
    name,
    muscle_groups: [muscle],
    secondary_groups: [],
    equipment: "Barbell",
    category: "strength",
    mechanic: "compound",
    force: null,
    level: "beginner",
    instructions: [],
    image_urls: [],
    tiktok_url: "",
  });
  return {
    CATALOGUE: [
      ex("bench", "Bench Press", "Chest"),
      ex("hip-thrust", "Hip Thrust", "Glutes"),
      ex("glute-bridge", "Glute Bridge", "Glutes"),
      ex("row", "Barbell Row", "Back"),
    ] as unknown as Exercise[],
  };
});

vi.mock("@/lib/catalogue", () => {
  const byId = new Map(CATALOGUE.map((e) => [e.id, e]));
  return { useCatalogue: () => ({ loading: false, exercises: CATALOGUE, get: (id: string) => byId.get(id) }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { WeeklyGoalsCard, addToDay, closedDay, daysLeftKeys } from "@/components/goals/WeeklyGoalsCard";

// "Today" is Wednesday 14 Oct 2026 (local); the week starts Monday.
const NOW = new Date(2026, 9, 14, 12, 0, 0);
const MON = "2026-10-12";
const TUE = "2026-10-13";
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const SUN = "2026-10-18";
const DAYS = [WED, THU, FRI, "2026-10-17", "2026-10-18"];
const short = (key: string) => new Date(key + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await Promise.all(db.tables.map((t) => t.clear()));
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A gym day with no routine (today by default), so the week is not empty and catch-up has a plan to show. */
const planGymDay = (date = WED) =>
  db.planned_days.add({ id: `row-${date}`, date, routine_id: null, status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString() });

async function renderCard(workouts: WorkoutLite[] = []) {
  render(<WeeklyGoalsCard workouts={workouts} />);
  const list = await screen.findByRole("list", { name: "Catch-up plan" });
  openDays();
  return list;
}

const toggles = () => within(plan()).getAllByRole("button").filter((b) => b.hasAttribute("aria-expanded"));
/** Days start closed; opens every one so its exercises can be read. */
const openDays = () => toggles().forEach((b) => b.getAttribute("aria-expanded") === "false" && fireEvent.click(b));

const plan = () => screen.getByRole("list", { name: "Catch-up plan" });
const day = (key: string) => within(plan()).getByRole("listitem", { name: short(key) });
const workoutOn = (date: string): WorkoutLite => ({
  id: date,
  started_at: new Date(date + "T09:00:00").toISOString(),
  ended_at: null,
  notes: null,
  volume: 0,
  setCount: 0,
  exercises: [],
});

describe("WeeklyGoalsCard catch-up swap", () => {
  it("each suggestion has a Swap link to the Exercises tab on its muscle, in pick mode", async () => {
    await planGymDay();
    await renderCard();
    const swap = (await screen.findAllByRole("link", { name: "Swap Bench Press" }))[0];
    const url = new URL(swap.getAttribute("href")!, "http://x");
    expect(url.pathname).toBe("/exercises");
    expect(url.searchParams.get("m")).toBe("Chest");
    expect(url.searchParams.get("swap")).toMatch(/^2026-10-\d\d\|bench$/);
    expect(url.searchParams.get("week")).toBe(MON);
    expect(url.searchParams.get("back")).toBe("/progress");
  });

  it("shows the exercise picked on the Exercises tab in place of the suggestion", async () => {
    await planGymDay();
    await renderCard();
    const swap = (await screen.findAllByRole("link", { name: "Swap Bench Press" }))[0];
    const key = new URL(swap.getAttribute("href")!, "http://x").searchParams.get("swap")!;
    const [date] = key.split("|");
    await saveSwap(MON, date, key.split("|")[1], "row");
    cleanup();
    await renderCard();
    await waitFor(() => expect(within(day(date)).getByRole("link", { name: "Barbell Row" })).toBeInTheDocument());
    // The pick counts for the muscle it replaces; no reason sentence is shown.
    expect(within(day(date)).getByText(/^\d+ sets? · Chest$/)).toBeInTheDocument();
    expect(within(day(date)).queryByText("Your pick for Chest")).not.toBeInTheDocument();
    expect(within(day(date)).queryByRole("link", { name: "Bench Press" })).not.toBeInTheDocument();
    // Swapping again starts from the original suggestion, so the new pick replaces the old one.
    const keys = within(day(date)).getAllByRole("link", { name: "Swap Barbell Row" }).map((l) => new URL(l.getAttribute("href")!, "http://x").searchParams.get("swap"));
    expect(keys).toContain(key);
  });

  it("adds the picked exercise, not the suggestion, to the workout", async () => {
    await planGymDay();
    await renderCard();
    const swap = (await screen.findAllByRole("link", { name: "Swap Bench Press" }))[0];
    const key = new URL(swap.getAttribute("href")!, "http://x").searchParams.get("swap")!;
    const [date] = key.split("|");
    await saveSwap(MON, date, key.split("|")[1], "row");
    cleanup();
    await renderCard();
    fireEvent.click(await within(day(date)).findByRole("button", { name: `Add Barbell Row to ${short(date)}` }));
    await waitFor(async () => expect((await getRoutine((await getDay(date))!.routine_id!))!.exercises.map((e) => e.exercise_id)).toContain("row"));
    expect((await getRoutine((await getDay(date))!.routine_id!))!.exercises.map((e) => e.exercise_id)).not.toContain("bench");
  });
});

describe("WeeklyGoalsCard catch-up plan", () => {
  it("starts every day closed with its counts, and a tap on the header opens and closes it", async () => {
    await planGymDay();
    render(<WeeklyGoalsCard workouts={[]} />);
    await screen.findByRole("list", { name: "Catch-up plan" });
    const header = within(day(WED)).getByRole("button", { name: /\d+ sets? · \d+ exercises?$/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(within(day(WED)).queryByRole("link")).not.toBeInTheDocument();
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(within(day(WED)).getAllByRole("link").length).toBeGreaterThan(0);
    // Left for the Exercises tab and back: still open.
    cleanup();
    render(<WeeklyGoalsCard workouts={[]} />);
    await screen.findByRole("list", { name: "Catch-up plan" });
    const again = within(day(WED)).getByRole("button", { name: /exercises?$/ });
    expect(again).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(again);
    expect(again).toHaveAttribute("aria-expanded", "false");
    expect(within(day(WED)).queryByRole("link")).not.toBeInTheDocument();
  });

  it("adds a closed day from its header button without opening it", async () => {
    await planGymDay();
    render(<WeeklyGoalsCard workouts={[]} />);
    await screen.findByRole("list", { name: "Catch-up plan" });
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    expect(await within(day(WED)).findByRole("status")).toHaveTextContent(`Planned a catch-up workout on ${short(WED)}.`);
    expect(within(day(WED)).getByRole("button", { name: /exercises?$/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("shows the plan on your training days with no AI call, and keeps the card", async () => {
    await planGymDay();
    await renderCard();
    expect(screen.getByRole("heading", { name: "Weekly goals" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Catch up" })).toBeInTheDocument();
    // 3 sessions a week, none done, none planned: three spread days (Wed, Fri, Sun).
    expect(screen.getByText(/^\d+ sets over \d days?$/)).toBeInTheDocument();
    expect(screen.queryByText(/remaining training days/)).not.toBeInTheDocument();
    const days = [WED, FRI, SUN].filter((k) => within(plan()).queryByRole("listitem", { name: short(k) }));
    expect(days.length).toBeGreaterThan(0);
    expect(within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ })).toHaveLength(days.length);
    expect(screen.getAllByRole("link", { name: "Bench Press" })[0]).toHaveAttribute("href", "/exercises/bench");
    expect(within(plan()).getByRole("button", { name: "Add to next workout" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("plans chest sets on the planned routine that trains chest, as more sets", async () => {
    const push = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    const pull = await createRoutine({ name: "Pull", exercises: [{ exercise_id: "row", target_sets: 4 }] });
    await planDay(THU, pull);
    await planDay(FRI, push);
    await renderCard();
    await waitFor(() => expect(within(day(FRI)).getByRole("link", { name: "Bench Press" })).toBeInTheDocument());
    // One muted line: "+" for sets on an exercise already in the routine, then the muscle. No reason sentence, no pill.
    expect(within(day(FRI)).getByText(/^\+\d+ sets? · Chest$/)).toBeInTheDocument();
    expect(within(day(FRI)).queryByText("Brings Chest to target")).not.toBeInTheDocument();
    // Back work goes to the pull day, on the exercise already in it.
    expect(within(day(THU)).getByRole("link", { name: "Barbell Row" })).toBeInTheDocument();
    expect(within(day(THU)).getByText(/^\+\d+ sets? · Back$/)).toBeInTheDocument();
  });

  it("counts sets already planned in a routine: shows them as projected, and suggests no more for that muscle", async () => {
    // Chest defaults to 11 sets a week; this routine plans all 11, so chest is already covered.
    const push = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 11 }] });
    await planDay(FRI, push);
    await renderCard();
    expect(screen.queryByLabelText("Already planned")).not.toBeInTheDocument();
    expect(screen.queryByText("Your planned routines already cover your remaining sets.")).not.toBeInTheDocument();
    // The Chest bar shows those sets as projected.
    expect(screen.getAllByLabelText("0 of 11 done, 11 more projected").length).toBeGreaterThan(0);
    // The key above the rows names the solid and striped parts.
    const key = screen.getByLabelText("Key");
    expect(within(key).getByText("Done")).toBeInTheDocument();
    expect(within(key).getByText("Planned")).toBeInTheDocument();
    expect(screen.queryByText(/Striped is projected/)).not.toBeInTheDocument();
    // No chest sets are suggested on any day.
    expect(within(plan()).queryByRole("link", { name: "Bench Press" })).not.toBeInTheDocument();
  });

  it("hides the Catch up section when every behind muscle is already planned", async () => {
    await saveGoals({ targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 4 } });
    const push = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, push);
    render(<WeeklyGoalsCard workouts={[]} />);
    expect(await screen.findByRole("heading", { name: "Weekly goals" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument());
    expect(screen.queryByText("Your planned routines already cover your remaining sets.")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Already planned")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
  });

  it("hides the Catch up section when nothing can be placed", async () => {
    await saveGoals({ sessionsPerWeek: 1, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 4 } });
    // Today holds a 24-set routine, the only training day left, so no chest sets fit.
    const big = await createRoutine({ name: "Big", exercises: [{ exercise_id: "row", target_sets: 24 }] });
    await planDay(WED, big);
    render(<WeeklyGoalsCard workouts={[]} />);
    expect(await screen.findByRole("heading", { name: "Weekly goals" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument());
    expect(screen.queryByText("No exercises could be placed this week.")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Could not fit")).not.toBeInTheDocument();
    // What could not be placed is listed as chips.
    const box = screen.getByRole("group", { name: "Didn't fit this week" });
    expect(within(box).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Chest 4"]);
    expect(within(box).queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the three muscles with most sets missing, and the rest behind a more chip", async () => {
    await planGymDay();
    await saveGoals({ sessionsPerWeek: 1, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 20, Back: 18, Glutes: 16, Neck: 3, Calves: 2 } });
    await renderCard();
    const box = screen.getByRole("group", { name: "Didn't fit this week" });
    const chips = () => within(box).getAllByRole("listitem").map((li) => li.textContent!).filter((x) => !/more|less/.test(x));
    const top = chips();
    // The free day takes 12 sets: Chest (furthest behind) gets a second piece, so Back is now the most missing.
    expect(top.map((x) => x.replace(/ [\d.]+$/, ""))).toEqual(["Back", "Chest", "Glutes"]);
    const more = within(box).getByRole("button", { name: "2 more" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(chips()).toEqual([...top, "Neck 3", "Calves 2"]);
    fireEvent.click(within(box).getByRole("button", { name: "Show less" }));
    expect(chips()).toEqual(top);
  });

  it("shows no 'didn't fit' box when everything fits", async () => {
    await planGymDay();
    await saveGoals({ sessionsPerWeek: 1, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 2 } });
    await renderCard();
    expect(screen.queryByRole("group", { name: "Didn't fit this week" })).not.toBeInTheDocument();
  });

  it("hides the Catch up section as soon as every suggestion has been added, and on the next open", async () => {
    await planGymDay();
    await saveGoals({ sessionsPerWeek: 1, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 2 } });
    await renderCard();
    fireEvent.click(await within(plan()).findByRole("button", { name: "Add to next workout" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument());
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
    expect((await getDay(WED))?.status).toBe("planned");
    // The added sets show as planned on the bars instead.
    expect(screen.getByLabelText("Key")).toBeInTheDocument();
    cleanup();
    render(<WeeklyGoalsCard workouts={[]} />);
    expect(await screen.findByRole("heading", { name: "Weekly goals" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument());
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
  });

  it("says nothing is added when the week's sessions are already done", async () => {
    // Mon, Tue and Wed (today): three sessions with a goal of three.
    await renderCard([workoutOn(MON), workoutOn(TUE), workoutOn(WED)]).catch(() => undefined);
    expect(await screen.findByText("You have done your 3 sessions this week, so no more are added.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
  });

  it("says no days are left, not that the sessions are done, when the rest of the week is skipped", async () => {
    // One session done of three, but every remaining day is skipped.
    await db.planned_days.bulkAdd(
      DAYS.map((date) => ({ id: `row-${date}`, date, routine_id: null, status: "skipped" as const, workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString() })),
    );
    render(<WeeklyGoalsCard workouts={[workoutOn(MON)]} />);
    expect(await screen.findByText("No training days are left this week to add sets to.")).toBeInTheDocument();
    expect(screen.queryByText(/so no more are added/)).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
  });

  it("does not plan on today when a workout is already logged today without a plan", async () => {
    await renderCard([workoutOn(WED)]);
    expect(within(plan()).queryByRole("listitem", { name: short(WED) })).not.toBeInTheDocument();
    expect(within(plan()).getAllByRole("listitem").length).toBeGreaterThan(0);
  });

  it("asks to plan the week first, with no suggestions, when nothing is planned or logged this week", async () => {
    render(<WeeklyGoalsCard workouts={[]} />);
    const link = await screen.findByRole("link", { name: "Plan your week" });
    expect(link).toHaveAttribute("href", "/");
    // A real button, not an underlined text link, with a line on why.
    expect(link).toHaveClass("btn-primary", "w-full");
    expect(link).not.toHaveClass("underline");
    expect(screen.getByText("Plan this week's workouts and Catch up will fit the missing sets into them.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Catch up" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add all to my week" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Didn't fit this week")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Key")).not.toBeInTheDocument();
  });

  it("does not show the empty-week line while loading", async () => {
    render(<WeeklyGoalsCard workouts={[]} />);
    // First render: nothing from the database has loaded yet.
    expect(screen.queryByText("Plan your week")).not.toBeInTheDocument();
    expect(await screen.findByText("Plan your week")).toBeInTheDocument();
  });

  it("still asks to plan first when the week only has skipped or moved days", async () => {
    await db.planned_days.bulkAdd(
      [THU, FRI].map((date, i) => ({ id: `row-${date}`, date, routine_id: null, status: (i ? "moved" : "skipped") as "moved" | "skipped", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString() })),
    );
    render(<WeeklyGoalsCard workouts={[]} />);
    expect(await screen.findByRole("link", { name: "Plan your week" })).toBeInTheDocument();
  });

  it("shows suggestions once a day is planned, even a gym day with no routine", async () => {
    await planGymDay(FRI);
    await renderCard();
    expect(screen.queryByText("Plan your week")).not.toBeInTheDocument();
  });

  it("shows suggestions once a day is done, or a workout is logged this week", async () => {
    await db.planned_days.add({ id: "row-mon", date: MON, routine_id: null, status: "done", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString() });
    await renderCard();
    expect(screen.queryByText("Plan your week")).not.toBeInTheDocument();
    cleanup();
    await db.planned_days.clear();
    await renderCard([workoutOn(MON)]);
    expect(screen.queryByText("Plan your week")).not.toBeInTheDocument();
  });

  it("says all targets are met when no muscle is behind", async () => {
    await saveGoals({ targets: Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])) });
    render(<WeeklyGoalsCard workouts={[]} />);
    expect(await screen.findByText("All weekly targets are met.")).toBeInTheDocument();
    // Nothing is planned, so there is no key.
    expect(screen.queryByLabelText("Key")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument();
  });

  it("one tap adds to a free day as a new Catch up routine and to a planned routine as a copy with more sets", async () => {
    const pushId = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, pushId);
    await renderCard();
    await waitFor(() => expect(within(day(FRI)).getByRole("link", { name: "Bench Press" })).toBeInTheDocument());
    const benchSets = Number(within(day(FRI)).getByText(/^\+\d+ sets? · Chest$/).textContent!.match(/\d+/)![0]);

    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    expect(await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`)).toBeInTheDocument();
    const wed = await getDay(WED);
    expect(wed?.status).toBe("planned");
    expect(await getRoutine(wed!.routine_id!)).toMatchObject({ name: "Catch up", source: "ai" });

    fireEvent.click(within(plan()).getByRole("button", { name: `Add to ${short(FRI)}` }));
    expect(await screen.findByText(`Added to Push on ${short(FRI)}.`)).toBeInTheDocument();
    const fri = await getDay(FRI);
    expect(fri?.routine_id).not.toBe(pushId);
    const copy = await getRoutine(fri!.routine_id!);
    expect(copy?.name).toBe("Push + catch up");
    expect(copy!.exercises.find((e) => e.exercise_id === "bench")!.target_sets).toBe(4 + benchSets);
    // The user's saved routine is untouched.
    expect((await getRoutine(pushId))!.exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["bench", 4]]);
  });

  it("does not reshuffle the other days after one is added", async () => {
    await planGymDay();
    await renderCard();
    const picks = () =>
      within(plan())
        .getAllByRole("link")
        .filter((l) => l.getAttribute("href")?.startsWith("/exercises/"))
        .map((l) => l.textContent);
    const before = picks();
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`);
    expect(picks()).toEqual(before);
    expect(within(plan()).getByRole("button", { name: `Add to ${short(FRI)}` })).toBeInTheDocument();
    expect(within(day(WED)).getByText("Added")).toBeInTheDocument();
  });

  it("Add all to my week plans every day in one tap and then hides Catch up", async () => {
    await planGymDay();
    await renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Add all to my week" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Add all to my week" })).not.toBeInTheDocument();
    expect((await getDay(WED))?.status).toBe("planned");
    expect((await getDay(FRI))?.status).toBe("planned");
  });

  it("hides Catch up once the saved plan is all added, though a new plan would still find room", async () => {
    // Chest needs 20 but Bench Press takes at most 6 added sets, so the plan is 6 sets and 14 do not fit.
    // Once added, the free day still has room for 2 more bench sets: a plan made afresh would suggest them.
    await saveGoals({ sessionsPerWeek: 1, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 20 } });
    await planGymDay();
    await renderCard();
    expect(within(day(WED)).getByText("6 sets · Chest")).toBeInTheDocument();
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument());
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Add/ })).not.toBeInTheDocument();
    // The added sets show as planned, and what did not fit is still listed.
    expect(screen.getByLabelText("0 of 20 done, 6 more projected")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Didn't fit this week" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Chest 14"]);
    // The same on the next open.
    cleanup();
    render(<WeeklyGoalsCard workouts={[]} />);
    expect(await screen.findByLabelText("0 of 20 done, 6 more projected")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument();
    // Taking the added routine off the day frees it: Catch up comes back with the saved plan.
    cleanup();
    await clearDay(WED);
    await planGymDay();
    await renderCard();
    expect(within(day(WED)).getByText("6 sets · Chest")).toBeInTheDocument();
    expect(within(plan()).getByRole("button", { name: "Add to next workout" })).toBeInTheDocument();
  });

  it("adding day by day keeps the saved plan while part is left, then hides Catch up once all of it is added", async () => {
    // Both rules at once: what Catch up added keeps its muscles' places in the plan made today (addedMuscles),
    // and once the whole saved plan is added the section hides (addedAll).
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 20, Back: 10, Glutes: 8 } });
    await planGymDay();
    await planGymDay(FRI);
    await renderCard();
    const parts = (key: string) => within(day(key)).getAllByText(/^\d+ sets · \w+$/).map((el) => el.textContent);
    const wedBefore = parts(WED);
    const friBefore = parts(FRI);
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`);
    // Part of the plan is added: Catch up stays with the same days and parts, and only Friday is left to add.
    expect(within(day(WED)).getByText("Added")).toBeInTheDocument();
    expect(parts(WED)).toEqual(wedBefore);
    expect(parts(FRI)).toEqual(friBefore);
    expect(within(plan()).queryByRole("button", { name: "Add to next workout" })).not.toBeInTheDocument();
    fireEvent.click(within(plan()).getByRole("button", { name: `Add to ${short(FRI)}` }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /^Add/ })).not.toBeInTheDocument();
    // The same on the next open.
    cleanup();
    render(<WeeklyGoalsCard workouts={[]} />);
    await screen.findByRole("list", { name: "Primary muscles" });
    await waitFor(() => expect(screen.getByLabelText(/^0 of 20 done, \d+ more projected$/)).toBeInTheDocument());
    expect(screen.queryByRole("heading", { name: "Catch up" })).not.toBeInTheDocument();
  });

  it("lists every muscle with a target, met or behind, with no show-all toggle", async () => {
    await saveGoals({ targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 11, Glutes: 1 } });
    // One glute set done this week, so Glutes is met and Chest is behind.
    const done: WorkoutLite = { ...workoutOn(WED), exercises: [{ exercise_id: "hip-thrust", sets: [{ is_warmup: false }] as never }] };
    await renderCard([done]);
    expect(screen.getAllByText("Chest").length).toBeGreaterThan(0);
    expect(screen.getByText("Glutes")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show all muscles/i })).not.toBeInTheDocument();
  });

  it.each(["week", "month"] as const)("keeps zero-goal muscles in the %s list with their sets only, outside the met count and Catch up", async (mode) => {
    await planGymDay();
    await saveGoals({ targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 11 } });
    const done: WorkoutLite = { ...workoutOn(WED), exercises: [{ exercise_id: "hip-thrust", sets: [{ is_warmup: false }, { is_warmup: false }, { is_warmup: false }] as never }] };
    render(<WeeklyGoalsCard workouts={[done]} mode={mode} />);
    expect(await screen.findByText(/^0 of 1 muscles met/)).toBeInTheDocument();
    expect((await screen.findAllByRole("button", { name: /history$/ })).map((b) => b.getAttribute("aria-label"))).toEqual(MUSCLE_GROUPS.map((m) => `${m} history`));
    expect(screen.getByRole("button", { name: "Glutes history" })).toHaveTextContent(/^Glutes3 sets$/);
    expect(screen.getByRole("button", { name: "Back history" })).toHaveTextContent(/^Back0 sets$/);
    if (mode === "month") return;
    await screen.findByRole("list", { name: "Catch-up plan" });
    openDays();
    expect(within(plan()).getAllByText(/· Chest$/).length).toBeGreaterThan(0);
    expect(within(plan()).queryByText(/· (Glutes|Back)$/)).toBeNull();
  });

  it("adds a single exercise from its own button, then the rest without repeating it", async () => {
    await planGymDay();
    await renderCard();
    const first = within(day(WED)).getAllByRole("button", { name: /^Add .+ to \w{3}$/ }).filter((b) => b.getAttribute("aria-label") !== "Add to next workout")[0];
    const name = first.getAttribute("aria-label")!.replace(/^Add /, "").replace(/ to \w{3}$/, "");
    fireEvent.click(first);
    expect(await screen.findByRole("button", { name: `${name} added` }, { timeout: 8000 })).toBeDisabled();
    // Only that exercise is on the day so far.
    const one = await getRoutine((await getDay(WED))!.routine_id!);
    expect(one!.exercises).toHaveLength(1);

    // The added label comes from the saved week, which can show before the first add has finished.
    const addAll = screen.getByRole("button", { name: "Add all to my week" });
    await waitFor(() => expect(addAll).toBeEnabled());
    fireEvent.click(addAll);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add all to my week" })).not.toBeInTheDocument());
    const all = await getRoutine((await getDay(WED))!.routine_id!);
    const ids = all!.exercises.map((e) => e.exercise_id);
    expect(new Set(ids).size).toBe(ids.length);
    // One catch-up routine per planned day: earlier copies are replaced, not left behind.
    const names = (await listRoutines()).map((r) => r.name);
    expect(names.filter((n) => n === "Catch up")).toHaveLength((await db.planned_days.toArray()).length);
  });

  it("adding does not star the exercises or let catch-up routines feed favourites", async () => {
    await planGymDay();
    await renderCard();
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`);
    expect((await db.meta.get("favorites"))?.value ?? []).toEqual([]);
  });

  it("adds today's picks to a workout in progress: more sets on one already in it, planned sets for a new one", async () => {
    await startWorkout({ name: "Now", exercises: [{ exercise_id: "hip-thrust", target_sets: 2 }] });
    const items = [
      { exercise_id: "hip-thrust", muscle: "Glutes" as const, date: WED, sets: 3, reason: "" },
      { exercise_id: "glute-bridge", muscle: "Glutes" as const, date: WED, sets: 2, reason: "" },
    ];
    const msg = await addToDay(WED, items, NOW);
    expect(msg).toBe("Added 5 sets to your current workout.");
    expect((await getActive())!.exercises.map((e) => [e.exercise_id, e.sets.length])).toEqual([["hip-thrust", 5], ["glute-bridge", 2]]);
    expect(await getDay(WED)).toBeUndefined();
    // A repeat tap adds nothing and says so.
    expect(await addToDay(WED, items, NOW)).toBe("Already added to your current workout.");
    expect((await getActive())!.exercises.map((e) => [e.exercise_id, e.sets.length])).toEqual([["hip-thrust", 5], ["glute-bridge", 2]]);
  });

  it("with a workout in progress, an exercise added on its own is not added again by the day's Add or after reopening", async () => {
    await planGymDay();
    await saveGoals({ sessionsPerWeek: 1, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 3, Glutes: 3 } });
    await startWorkout({ name: "Now", exercises: [{ exercise_id: "bench", target_sets: 2 }] });
    await renderCard();
    const sets = () => getActive().then((w) => w!.exercises.map((e) => [e.exercise_id, e.sets.length]));
    fireEvent.click(await within(day(WED)).findByRole("button", { name: `Add Bench Press to ${short(WED)}` }));
    expect(await within(day(WED)).findByText("Added 3 sets to your current workout.")).toBeInTheDocument();
    expect(await sets()).toEqual([["bench", 5]]);
    // The day's Add takes only what is left: the glute pick, with its 3 planned sets.
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await waitFor(async () => expect(await sets()).toHaveLength(2));
    const after = await sets();
    expect(after[0]).toEqual(["bench", 5]);
    expect(after[1][1]).toBe(3);
    expect(within(day(WED)).getByRole("status")).toHaveTextContent("Added 3 sets to your current workout.");
    // Reopened, the plan shows them as added and offers no second add.
    cleanup();
    await renderCard();
    expect(await within(day(WED)).findByRole("button", { name: "Bench Press added" })).toBeDisabled();
    expect(within(day(WED)).getByText("Added")).toBeInTheDocument();
    expect(within(plan()).queryByRole("button", { name: "Add to next workout" })).not.toBeInTheDocument();
    expect(await sets()).toEqual(after);
  });

  /** A workout in progress and one day to plan (today), with Chest and Glutes behind by 3 sets each. */
  async function liveDay() {
    await planGymDay();
    await saveGoals({ sessionsPerWeek: 1, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 3, Glutes: 3 } });
    await startWorkout({ name: "Now", exercises: [{ exercise_id: "row", target_sets: 2 }] });
    await renderCard();
  }
  const liveSets = () => getActive().then((w) => w!.exercises.map((e) => [e.exercise_id, e.sets.length]));
  const benchButton = () => within(day(WED)).findByRole("button", { name: `Add Bench Press to ${short(WED)}` });
  const bench = () => getActive().then((w) => w!.exercises.find((e) => e.exercise_id === "bench")!);

  it.each([
    ["the exercise is removed", async () => removeExercise((await bench()).id)],
    ["the exercise is swapped out", async () => swapExercise((await bench()).id, "hip-thrust")],
    ["its sets are removed", async () => {
      const ex = await bench();
      for (const s of ex.sets) await removeSet(ex.id, s.id);
    }],
  ])("offers an added exercise again once %s", async (_, takeOut) => {
    await liveDay();
    fireEvent.click(await benchButton());
    expect(await within(day(WED)).findByRole("button", { name: "Bench Press added" })).toBeDisabled();
    await takeOut();
    // Still the same open card, and again after reopening it.
    expect(await benchButton()).toBeEnabled();
    cleanup();
    await renderCard();
    fireEvent.click(await benchButton());
    expect(await within(day(WED)).findByRole("button", { name: "Bench Press added" })).toBeDisabled();
    expect((await bench()).sets).toHaveLength(3);
  });

  it.each(["its own button", "the day's Add"])("adds the sets a swap moves onto an added exercise once, with %s", async (how) => {
    await liveDay();
    fireEvent.click(await benchButton());
    await within(day(WED)).findByRole("button", { name: "Bench Press added" });
    const glutes = within(day(WED)).getByRole("link", { name: /^Swap (Hip Thrust|Glute Bridge)$/ });
    const key = new URL(glutes.getAttribute("href")!, "http://x").searchParams.get("swap")!;
    await saveSwap(MON, key.split("|")[0], key.split("|")[1], "bench");
    cleanup();
    await renderCard();

    // The picks are read after the first render.
    expect(await within(day(WED)).findByText("6 sets · Chest")).toBeInTheDocument();
    const button = await benchButton();
    // Part of it is in the workout already, so it can no longer be swapped.
    await waitFor(() => expect(within(day(WED)).queryByRole("link", { name: "Swap Bench Press" })).not.toBeInTheDocument());
    fireEvent.click(how === "its own button" ? button : within(plan()).getByRole("button", { name: "Add to next workout" }));
    expect(await within(day(WED)).findByText("Added 3 sets to your current workout.")).toBeInTheDocument();
    expect(await within(day(WED)).findByRole("button", { name: "Bench Press added" })).toBeDisabled();
    expect(await liveSets()).toEqual([["row", 2], ["bench", 6]]);
    cleanup();
    await renderCard();
    expect(await within(day(WED)).findByRole("button", { name: "Bench Press added" })).toBeDisabled();
  });

  it.each([
    ["19:59", 19, 59, false, true],
    ["20:00", 20, 0, false, false],
    ["20:00 with a workout in progress", 20, 0, true, true],
  ])("at %s plans on today: %s", async (_, h, m, live, onToday) => {
    vi.setSystemTime(new Date(2026, 9, 14, h, m));
    await planGymDay();
    if (live) await startWorkout({ name: "Now" });
    await renderCard();
    expect(within(plan()).queryByRole("listitem", { name: short(WED) }) !== null).toBe(onToday);
    expect(within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ }).length).toBeGreaterThan(0);
  });

  it("after 20:00 still counts today's planned routine as planned, and adds nothing to today", async () => {
    vi.setSystemTime(new Date(2026, 9, 14, 21, 0));
    const push = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(WED, push);
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 4, Glutes: 3 } });
    await renderCard();
    expect(screen.getByLabelText("0 of 4 done, 4 more projected")).toBeInTheDocument();
    expect(within(plan()).queryByRole("listitem", { name: short(WED) })).not.toBeInTheDocument();
    expect(within(plan()).queryByRole("link", { name: "Bench Press" })).not.toBeInTheDocument();
    // Today is one of the two sessions, so only one more day is planned.
    expect(within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ })).toHaveLength(1);
  });

  it("on the last evening of the week says no days are left", async () => {
    vi.setSystemTime(new Date(2026, 9, 18, 21, 0));
    render(<WeeklyGoalsCard workouts={[workoutOn(MON)]} />);
    expect(await screen.findByText("No training days are left this week to add sets to.")).toBeInTheDocument();
  });

  it("addToDay twice on one day replaces its catch-up copy and leaves the saved routine alone", async () => {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, id);
    await addToDay(FRI, [{ exercise_id: "bench", muscle: "Chest", date: FRI, sets: 2, reason: "" }], NOW);
    const msg = await addToDay(FRI, [{ exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "" }], NOW);
    expect(msg).toBe(`Added to Push on ${short(FRI)}.`);
    expect((await listRoutines()).map((r) => r.name).sort()).toEqual(["Push", "Push + catch up"]);
    const copy = await getRoutine((await getDay(FRI))!.routine_id!);
    expect(copy!.exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["bench", 6], ["row", 3]]);
  });

  it("addToDay adds sets to an exercise already in the day's routine and keeps a catch-up name from stacking", async () => {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4, target_reps: "6-8" }] });
    await planDay(FRI, id);
    await addToDay(FRI, [{ exercise_id: "bench", muscle: "Chest", date: FRI, sets: 2, reason: "" }], NOW);
    const first = await getRoutine((await getDay(FRI))!.routine_id!);
    expect(first!.name).toBe("Push + catch up");
    expect(first!.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])).toEqual([["bench", 6, "6-8"]]);

    await addToDay(FRI, [{ exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "" }], NOW);
    const second = await getRoutine((await getDay(FRI))!.routine_id!);
    expect(second!.name).toBe("Push + catch up");
    expect(second!.exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["bench", 6], ["row", 3]]);
  });

  it("addToDay gives each exercise it writes target reps from last time, else 8-12, and keeps the routine's own", async () => {
    // Last time: 2 sets of row at 10 and 7 reps.
    vi.useRealTimers();
    await startWorkout({ exercises: [{ exercise_id: "row", target_sets: 2 }] });
    for (const [i, reps] of [10, 7].entries()) {
      const ex = (await getActive())!.exercises[0];
      await updateSet(ex.id, ex.sets[i].id, { weight: 50, reps });
      await toggleSetDone(ex.id, ex.sets[i].id);
    }
    await finishWorkout();
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });

    // A free day: a new Catch up routine, in the order given.
    await addToDay(WED, [{ exercise_id: "row", muscle: "Back", date: WED, sets: 3, reason: "" }, { exercise_id: "hip-thrust", muscle: "Glutes", date: WED, sets: 2, reason: "" }], NOW);
    const fresh = await getRoutine((await getDay(WED))!.routine_id!);
    expect(fresh!.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])).toEqual([["row", 3, "7-10"], ["hip-thrust", 2, "8-12"]]);

    // A planned routine: its exercises keep their order and reps, new ones follow with theirs.
    const id = await createRoutine({ name: "Legs", exercises: [{ exercise_id: "hip-thrust", target_sets: 3, target_reps: "15" }, { exercise_id: "bench", target_sets: 3, target_reps: "5" }] });
    await planDay(FRI, id);
    await addToDay(FRI, [{ exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "" }, { exercise_id: "hip-thrust", muscle: "Glutes", date: FRI, sets: 2, reason: "" }], NOW);
    const copy = await getRoutine((await getDay(FRI))!.routine_id!);
    expect(copy!.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])).toEqual([["hip-thrust", 5, "15"], ["bench", 3, "5"], ["row", 3, "7-10"]]);

    // A workout in progress: a new exercise gets reps from last time too.
    await startWorkout({ name: "Now", exercises: [{ exercise_id: "bench", target_reps: "5" }] });
    await addToDay(WED, [{ exercise_id: "row", muscle: "Back", date: WED, sets: 2, reason: "" }, { exercise_id: "bench", muscle: "Chest", date: WED, sets: 1, reason: "" }], NOW);
    expect((await getActive())!.exercises.map((e) => [e.exercise_id, e.target_reps])).toEqual([["bench", "5"], ["row", "7-10"]]);
  });

  it("plan, add, plan again: a day that used its 12 added sets is offered nothing more", async () => {
    await saveGoals({ sessionsPerWeek: 1 });
    await planGymDay();
    await renderCard();
    const first = Number(within(day(WED)).getByText(/^\d+ sets? · \d+ exercises?$/).textContent!.match(/\d+/)![0]);
    expect(first).toBe(MAX_ADDED_SETS_FREE_DAY);
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument());
    cleanup();

    // Opened again (as after a reload), the plan counts what was added: nothing more for Wednesday.
    render(<WeeklyGoalsCard workouts={[]} />);
    await screen.findByLabelText("Didn't fit this week");
    expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument();
  });

  it("keeps the saved plan after a reload: an added day shows Added, the others stay as they were", async () => {
    await saveGoals({ sessionsPerWeek: 3 });
    await planGymDay();
    await renderCard();
    const before = within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ }).map((li) => li.textContent);
    expect(before.length).toBeGreaterThan(1);
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`);
    const saved = (await db.catch_up_weeks.get(MON))!.data;
    expect(saved.plan!.trainingDays).toContain(WED);
    expect(saved.done.length).toBeGreaterThan(0);
    cleanup();

    // Without the saved week the plan would now differ (Wednesday's sets count as used); it shows as it was.
    await renderCard();
    await waitFor(() => expect(within(day(WED)).getByText("Added")).toBeInTheDocument());
    const after = within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ });
    expect(after).toHaveLength(before.length);
    expect(after.slice(1).some((li) => within(li).queryAllByRole("button", { name: /^Add/ }).length > 0)).toBe(true);
  });

  it("drops a saved day once a workout is logged on it, and a day that has passed", async () => {
    await saveGoals({ sessionsPerWeek: 3 });
    await planGymDay();
    await renderCard();
    const days = within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ }).map((li) => li.getAttribute("aria-label"));
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`);
    cleanup();
    // Trained today, then the next day: today's entry is gone either way.
    render(<WeeklyGoalsCard workouts={[workoutOn(WED)]} />);
    await screen.findByRole("list", { name: "Catch-up plan" });
    expect(within(plan()).queryByRole("listitem", { name: short(WED) })).not.toBeInTheDocument();
    cleanup();
    vi.setSystemTime(new Date(2026, 9, 15, 12));
    render(<WeeklyGoalsCard workouts={[]} />);
    await screen.findByRole("list", { name: "Catch-up plan" });
    // Wednesday passed without a workout, so the saved days stay and its sets are planned again on Thursday.
    expect(within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ }).map((li) => li.getAttribute("aria-label"))).toEqual([short("2026-10-15"), ...days.slice(1)]);
  });

  it("plans afresh when every day of the saved plan was skipped, instead of going quiet", async () => {
    await saveGoals({ sessionsPerWeek: 3 });
    await planGymDay(FRI);
    await savePlan(MON, { trainingDays: [THU], additions: [{ exercise_id: "bench", muscle: "Chest", date: THU, sets: 3, reason: "", in_routine: false, also: [] }] });
    await db.planned_days.add({ id: "row-thu", date: THU, routine_id: null, status: "skipped", workout_id: null, skip_reason: "busy", skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString() });
    await renderCard();
    expect(within(plan()).getByRole("listitem", { name: short(FRI) })).toBeInTheDocument();
    expect(within(plan()).queryByRole("listitem", { name: short(THU) })).not.toBeInTheDocument();
    // Adding from the new plan saves it in place of the used-up one.
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    expect(await within(plan()).findByRole("status")).toHaveTextContent(`Planned a catch-up workout on ${short(WED)}.`);
    await waitFor(async () => expect((await db.catch_up_weeks.get(MON))!.data.done.length).toBeGreaterThan(0));
    expect((await db.catch_up_weeks.get(MON))!.data.plan!.trainingDays).not.toContain(THU);
  });

  it("opening Swap and coming back without a pick saves no plan", async () => {
    await planGymDay();
    await renderCard();
    expect(await db.catch_up_weeks.count()).toBe(0);
    fireEvent.click((await screen.findAllByRole("link", { name: "Swap Bench Press" }))[0]);
    expect(sessionStorage.getItem("lift.catchUpPlanStash")).not.toBeNull();
    expect(await db.catch_up_weeks.count()).toBe(0);
    cleanup();
    await renderCard();
    // Back on the plan, the stash kept for the pick is gone, so a later pick cannot bring it back.
    // It is dropped in the plan's mount effect, which can run a moment after the plan first shows (the live queries load outside act).
    await waitFor(() => expect(sessionStorage.getItem("lift.catchUpPlanStash")).toBeNull());
    expect(await db.catch_up_weeks.count()).toBe(0);
  });

  it("frees an Added mark when its day is re-planned with another routine", async () => {
    await saveGoals({ sessionsPerWeek: 3 });
    await planGymDay();
    await renderCard();
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`);
    cleanup();
    await renderCard();
    await waitFor(() => expect(within(day(WED)).getByText("Added")).toBeInTheDocument());
    cleanup();
    await clearDay(WED);
    await planDay(WED, await createRoutine({ name: "Legs", exercises: [{ exercise_id: "hip-thrust" }] }));
    await renderCard();
    await waitFor(() => expect(within(plan()).getByRole("button", { name: "Add to next workout" })).toBeInTheDocument());
    expect(within(day(WED)).queryByText("Added")).not.toBeInTheDocument();
  });

  it("the bars and Didn't fit follow the saved plan, brought up to date with what is still behind", async () => {
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 20, Back: 10 } });
    await planGymDay(FRI);
    await savePlan(MON, {
      trainingDays: [FRI],
      additions: [{ exercise_id: "bench", muscle: "Chest", date: FRI, sets: 4, reason: "", in_routine: false, also: [] }],
      unmet: [{ muscle: "Back", sets: 5 }],
    });
    await renderCard();
    // The plan made today uses Friday (planned) and Wednesday (the free day furthest from it). Neither has a routine
    // of the user's, so each takes up to MAX_ADDED_SETS_FREE_DAY (12) sets. Bench Press and Barbell Row are the only
    // Chest and Back exercises, and one exercise takes at most MAX_SETS (6) added sets on a day, so each day holds
    // 6 Chest and 6 Back at most. Today's plan: Wednesday Bench 6, Row 5; Friday Row 5, Bench 6; Chest 8 left over.
    // reconcilePlan keeps the saved Friday Bench 4 and tops each muscle up from today's plan:
    // Chest needs 20 but today's plan places only 12, so 12 - 4 = 8 more: Wednesday Bench 6, then 2 on Friday's Bench (4 + 2 = 6).
    // Back needs 10 and today's plan places all 10: Wednesday Row 5 and Friday Row 5.
    expect(within(day(FRI)).getByText("6 sets · Chest")).toBeInTheDocument();
    expect(within(day(WED)).getByText("6 sets · Chest")).toBeInTheDocument();
    expect(within(day(WED)).getByText("5 sets · Back")).toBeInTheDocument();
    expect(within(day(FRI)).getByText("5 sets · Back")).toBeInTheDocument();
    expect(screen.getByLabelText("0 of 20 done, 12 more projected")).toBeInTheDocument();
    expect(screen.getByLabelText("0 of 10 done, 10 more projected")).toBeInTheDocument();
    // Didn't fit follows the plan as it is now, not the saved Back 5: Back all fits, Chest 20 - 12 = 8 does not.
    expect(within(screen.getByRole("group", { name: "Didn't fit this week" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Chest 8"]);
  });

  it("drops the saved plan's Didn't fit once the plan brought up to date fits everything", async () => {
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 10, Back: 5 } });
    await planGymDay(FRI);
    await savePlan(MON, {
      trainingDays: [FRI],
      additions: [{ exercise_id: "bench", muscle: "Chest", date: FRI, sets: 4, reason: "", in_routine: false, also: [] }],
      unmet: [{ muscle: "Back", sets: 5 }],
    });
    await renderCard();
    // The saved suggestion stays as it was; the sets it leaves behind are planned on the days the week still has.
    // A day with no routine of the user's takes up to MAX_ADDED_SETS_FREE_DAY sets, so all of it fits.
    expect(within(day(FRI)).getByText("4 sets · Chest")).toBeInTheDocument();
    expect(within(day(WED)).getByText("6 sets · Chest")).toBeInTheDocument();
    expect(within(day(WED)).getByText("2 sets · Back")).toBeInTheDocument();
    expect(within(day(FRI)).getByText("3 sets · Back")).toBeInTheDocument();
    expect(screen.getByLabelText("0 of 10 done, 10 more projected")).toBeInTheDocument();
    expect(screen.getByLabelText("0 of 5 done, 5 more projected")).toBeInTheDocument();
    // The saved plan's Didn't fit (Back 5) follows the plan as it is now: nothing is left over.
    expect(screen.queryByRole("group", { name: "Didn't fit this week" })).not.toBeInTheDocument();
  });

  it("lists what still does not fit once the saved plan is brought up to date", async () => {
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 7, Back: 14 } });
    await planGymDay(FRI);
    await savePlan(MON, {
      trainingDays: [FRI],
      additions: [{ exercise_id: "bench", muscle: "Chest", date: FRI, sets: 4, reason: "", in_routine: false, also: [] }],
      unmet: [{ muscle: "Back", sets: 14 }],
    });
    await renderCard();
    // The saved suggestion stays as it was; the sets it leaves behind are planned on the days the week still has.
    // Both days are free days, so each takes up to 12 added sets (MAX_ADDED_SETS_FREE_DAY).
    expect(within(day(FRI)).getByText("4 sets · Chest")).toBeInTheDocument();
    expect(within(day(WED)).getByText("3 sets · Chest")).toBeInTheDocument();
    expect(within(day(WED)).getByText("6 sets · Back")).toBeInTheDocument();
    expect(within(day(FRI)).getByText("5 sets · Back")).toBeInTheDocument();
    expect(screen.getByLabelText("0 of 7 done, 7 more projected")).toBeInTheDocument();
    expect(screen.getByLabelText("0 of 14 done, 11 more projected")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Didn't fit this week" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Back 3"]);
  });

  it("keeps a saved plan as it is while nothing behind it changed, even where a new plan would differ", async () => {
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 3 } });
    await planGymDay();
    await planGymDay(FRI);
    await savePlan(MON, { trainingDays: [WED, FRI], additions: [{ exercise_id: "bench", muscle: "Chest", date: FRI, sets: 3, reason: "", in_routine: false, also: [] }] });
    await renderCard();
    expect(within(day(FRI)).getByText("3 sets · Chest")).toBeInTheDocument();
    expect(within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ }).map((li) => li.getAttribute("aria-label"))).toEqual([short(FRI)]);
  });

  it("an add over several days keeps its Added marks while each day's sets change what is behind", async () => {
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 6, Back: 3 } });
    await planGymDay();
    await planGymDay(FRI);
    await savePlan(MON, {
      trainingDays: [WED, FRI],
      additions: [
        { exercise_id: "bench", muscle: "Chest", date: WED, sets: 3, reason: "", in_routine: false, also: [] },
        { exercise_id: "bench", muscle: "Chest", date: FRI, sets: 3, reason: "", in_routine: false, also: [] },
        { exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "", in_routine: false, also: [] },
      ],
    });
    await renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Add all to my week" }));
    // Every day ends up added and Catch up hides, with nothing re-planned on the way.
    await waitFor(async () => expect((await db.catch_up_weeks.get(MON))!.data.done).toHaveLength(3));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Catch-up plan" })).not.toBeInTheDocument());
    const saved = (await db.catch_up_weeks.get(MON))!.data.plan!;
    expect(saved.additions.map((a) => [a.date, a.exercise_id, a.sets])).toEqual([[WED, "bench", 3], [FRI, "bench", 3], [FRI, "row", 3]]);
  });

  it("trims a saved suggestion once its muscle was trained on another day, so it is not overshot", async () => {
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 6, Back: 3 } });
    await planGymDay(FRI);
    await savePlan(MON, {
      trainingDays: [FRI],
      additions: [
        { exercise_id: "bench", muscle: "Chest", date: FRI, sets: 6, reason: "", in_routine: false, also: [] },
        { exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "", in_routine: false, also: [] },
      ],
    });
    const sets = (n: number) => Array.from({ length: n }, () => ({ reps: 8, weight: 60, is_warmup: false }));
    // Four Chest sets logged on Tuesday: only two are still behind.
    await renderCard([{ ...workoutOn(TUE), exercises: [{ exercise_id: "bench", sets: sets(4) }] }]);
    expect(within(day(FRI)).getByText("2 sets · Chest")).toBeInTheDocument();
    expect(within(day(FRI)).getByText("3 sets · Back")).toBeInTheDocument();
    expect(screen.getByLabelText("4 of 6 done, 2 more projected")).toBeInTheDocument();
    cleanup();
    // Chest met on Tuesday: its suggestion goes, the Back one stays as it was.
    await renderCard([{ ...workoutOn(TUE), exercises: [{ exercise_id: "bench", sets: sets(6) }] }]);
    expect(within(day(FRI)).queryByText(/Chest$/)).not.toBeInTheDocument();
    expect(within(day(FRI)).getByText("3 sets · Back")).toBeInTheDocument();
  });

  it("plans a skipped day's sets again on the days left, and saves that plan at the next add", async () => {
    await saveGoals({ sessionsPerWeek: 2, targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0])), Chest: 3, Back: 3 } });
    await planGymDay(FRI);
    await savePlan(MON, {
      trainingDays: [THU, FRI],
      additions: [
        { exercise_id: "bench", muscle: "Chest", date: THU, sets: 3, reason: "", in_routine: false, also: [] },
        { exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "", in_routine: false, also: [] },
      ],
    });
    await db.planned_days.add({ id: "row-thu", date: THU, routine_id: null, status: "skipped", workout_id: null, skip_reason: "busy", skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString() });
    await renderCard();
    expect(within(plan()).queryByRole("listitem", { name: short(THU) })).not.toBeInTheDocument();
    // Friday keeps its Back sets; the 3 Chest sets Thursday was for are planned again.
    expect(within(day(FRI)).getByText("3 sets · Back")).toBeInTheDocument();
    // Both Chest and Back show their 3 sets as planned.
    expect(screen.getAllByLabelText("0 of 3 done, 3 more projected")).toHaveLength(2);
    const chestDay = within(plan()).getAllByRole("listitem", { name: /^\w{3}$/ }).find((li) => within(li).queryByText("3 sets · Chest"));
    expect(chestDay).toBeDefined();
    // Adding saves the plan as it is now, with the Back suggestion as it was.
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    await waitFor(async () => expect((await db.catch_up_weeks.get(MON))!.data.done.length).toBeGreaterThan(0));
    const saved = (await db.catch_up_weeks.get(MON))!.data.plan!;
    expect(saved.additions.some((a) => a.muscle === "Chest" && a.date !== THU && a.sets === 3)).toBe(true);
    expect(saved.additions).toContainEqual(expect.objectContaining({ exercise_id: "row", date: FRI, sets: 3 }));
  });

  it("records added sets per day, carries them over to a later copy, and frees them when the day is re-planned", async () => {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, id);
    await addToDay(FRI, [{ exercise_id: "bench", muscle: "Chest", date: FRI, sets: 2, reason: "" }], NOW);
    await addToDay(FRI, [{ exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "" }], NOW);
    await addToDay(THU, [{ exercise_id: "hip-thrust", muscle: "Glutes", date: THU, sets: 2, reason: "" }], NOW);
    const rec = (await db.catch_up_weeks.get(MON))!.data.added;
    expect(usedByDay(rec, await db.planned_days.toArray())).toEqual(new Map([[FRI, 5], [THU, 2]]));
    // Re-planning Friday with the user's own routine frees its allowance.
    await planDay(FRI, id);
    expect(usedByDay(rec, await db.planned_days.toArray())).toEqual(new Map([[THU, 2]]));
  });

  it("leaves a done or skipped day alone", async () => {
    const id = await createRoutine({ name: "Legs", exercises: [{ exercise_id: "row" }] });
    await planDay(THU, id);
    await db.planned_days.update((await getDay(THU))!.id, { status: "done" });
    const before = await listRoutines();
    const msg = await addToDay(THU, [{ exercise_id: "hip-thrust", muscle: "Glutes", date: THU, sets: 2, reason: "" }], NOW);
    expect(msg).toBe(`${short(THU)} already has a finished or skipped workout.`);
    expect((await getDay(THU))?.routine_id).toBe(id);
    expect(await listRoutines()).toHaveLength(before.length);
  });

  /** Uploads queued per table (and op), for checking that an add queues each row once. */
  const queued = async () => {
    const out: Record<string, number> = {};
    for (const i of await db.outbox.toArray()) out[`${i.table} ${i.op}`] = (out[`${i.table} ${i.op}`] ?? 0) + 1;
    return out;
  };
  const benchOn = (date: string) => ({ exercise_id: "bench", muscle: "Chest" as const, date, sets: 2, reason: "" });

  it("a double call on a free day plans one Catch up routine, records it once and queues each row once", async () => {
    const [a, b] = await Promise.all([addToDay(WED, [benchOn(WED)], NOW), addToDay(WED, [benchOn(WED)], NOW)]);
    expect([a, b]).toEqual([`Planned a catch-up workout on ${short(WED)}.`, `Already added to ${short(WED)}.`]);
    const routines = await listRoutines();
    expect(routines.map((r) => r.name)).toEqual(["Catch up"]);
    expect((await getDay(WED))!.routine_id).toBe(routines[0].id);
    const week = (await db.catch_up_weeks.get(MON))!.data;
    expect(week.added[WED]).toEqual({ routine_id: routines[0].id, sets: 2 });
    // The parts are marked added in the same write as the record.
    expect(week.done).toEqual([`${WED}|bench`]);
    expect(await queued()).toEqual({ "routines upsert": 1, "routine_exercises upsert": 1, "planned_days upsert": 1, "catch_up_weeks upsert": 1 });
  });

  it("a double call on a day with a routine makes one copy with the sets added once", async () => {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, id);
    const [a, b] = await Promise.all([addToDay(FRI, [benchOn(FRI)], NOW), addToDay(FRI, [benchOn(FRI)], NOW)]);
    expect([a, b]).toEqual([`Added to Push on ${short(FRI)}.`, `Already added to ${short(FRI)}.`]);
    expect((await listRoutines()).map((r) => r.name).sort()).toEqual(["Push", "Push + catch up"]);
    const copy = await getRoutine((await getDay(FRI))!.routine_id!);
    expect(copy!.exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["bench", 6]]);
    expect((await db.catch_up_weeks.get(MON))!.data.added[FRI].sets).toBe(2);
    // Push and its copy, nothing orphaned or deleted.
    expect((await queued())["routines upsert"]).toBe(2);
    expect((await queued())["routines delete"]).toBeUndefined();
  });

  it("a repeat after the add has finished adds nothing, until the day is planned with something else", async () => {
    await addToDay(WED, [benchOn(WED)], NOW);
    const before = await queued();
    expect(await addToDay(WED, [benchOn(WED)], NOW)).toBe(`Already added to ${short(WED)}.`);
    expect(await listRoutines()).toHaveLength(1);
    expect(await queued()).toEqual(before);
    // Re-planned, what Catch up added there no longer stands, so the add goes in again.
    await planDay(WED, await createRoutine({ name: "Legs", exercises: [{ exercise_id: "row" }] }));
    expect(await addToDay(WED, [benchOn(WED)], NOW)).toBe(`Added to Legs on ${short(WED)}.`);
    expect((await getRoutine((await getDay(WED))!.routine_id!))!.exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["row", 3], ["bench", 2]]);
  });

  it("adds only the parts of an entry not yet added", async () => {
    const parts = [{ key: `${FRI}|bench`, sets: 2 }, { key: `${FRI}|bench|fly`, sets: 3 }];
    await addToDay(FRI, [{ ...benchOn(FRI), parts: [parts[0]] }], NOW);
    expect(await addToDay(FRI, [{ ...benchOn(FRI), sets: 5, parts }], NOW)).toBe(`Added to Catch up on ${short(FRI)}.`);
    const routines = await listRoutines();
    expect(routines).toHaveLength(1);
    expect(routines[0].exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["bench", 5]]);
    expect((await db.catch_up_weeks.get(MON))!.data).toMatchObject({ added: { [FRI]: { sets: 5 } }, done: parts.map((p) => p.key) });
  });

  it("a failure part way leaves no half state: no routine, the day and the week as they were, nothing queued", async () => {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, id);
    const before = await queued();
    // The week's record is the last write: it fails after the routine and the day were written.
    const put = vi.spyOn(db.catch_up_weeks, "put").mockRejectedValueOnce(new Error("closed"));
    await expect(addToDay(FRI, [benchOn(FRI)], NOW)).rejects.toThrow();
    put.mockRestore();
    expect((await listRoutines()).map((r) => r.name)).toEqual(["Push"]);
    expect((await getDay(FRI))!.routine_id).toBe(id);
    expect(await db.catch_up_weeks.count()).toBe(0);
    expect(await queued()).toEqual(before);
    // Tried again, it goes in once.
    expect(await addToDay(FRI, [benchOn(FRI)], NOW)).toBe(`Added to Push on ${short(FRI)}.`);
    expect((await listRoutines()).map((r) => r.name).sort()).toEqual(["Push", "Push + catch up"]);
  });

  it("a failed second add keeps the first copy planned and recorded", async () => {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, id);
    await addToDay(FRI, [benchOn(FRI)], NOW);
    const first = (await getDay(FRI))!.routine_id!;
    const rec = (await db.catch_up_weeks.get(MON))!.data;
    const put = vi.spyOn(db.catch_up_weeks, "put").mockRejectedValueOnce(new Error("closed"));
    await expect(addToDay(FRI, [{ exercise_id: "row", muscle: "Back", date: FRI, sets: 3, reason: "" }], NOW)).rejects.toThrow();
    put.mockRestore();
    expect((await getDay(FRI))!.routine_id).toBe(first);
    expect(await getRoutine(first)).toBeDefined();
    expect((await listRoutines()).map((r) => r.name).sort()).toEqual(["Push", "Push + catch up"]);
    expect((await db.catch_up_weeks.get(MON))!.data).toEqual(rec);
  });

  /** A week row so close to the size cap that no added record fits in it. */
  async function fullWeek() {
    const empty = { plan: null, swaps: { k: "" }, added: {}, done: [] };
    const pad = "a".repeat(32_768 - new TextEncoder().encode(JSON.stringify(empty)).length - 10);
    await db.catch_up_weeks.put({ week: MON, data: { ...empty, swaps: { k: pad } }, updated_at: NOW.toISOString() });
  }

  it("undoes the add when the week's row is too big to take the record", async () => {
    await fullWeek();
    const fail = addToDay(WED, [benchOn(WED)], NOW);
    await expect(fail).rejects.toThrow("Catch up record not saved");
    await expect(fail).rejects.toMatchObject({ text: "This week's Catch up record is full." });
    expect(await listRoutines()).toEqual([]);
    expect(await getDay(WED)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
  });

  it("a day that has passed is not planned and leaves nothing behind", async () => {
    const fail = addToDay(TUE, [benchOn(TUE)], NOW);
    await expect(fail).rejects.toThrow("Day not planned");
    await expect(fail).rejects.toMatchObject({ text: "That day has passed." });
    expect(await listRoutines()).toEqual([]);
    expect(await getDay(TUE)).toBeUndefined();
    expect(await db.catch_up_weeks.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("tells the user the week's record is full, and plans nothing", async () => {
    await planGymDay();
    await fullWeek();
    await renderCard();
    fireEvent.click(within(plan()).getByRole("button", { name: "Add to next workout" }));
    expect(await within(day(WED)).findByText("This week's Catch up record is full.")).toBeInTheDocument();
    expect(await listRoutines()).toEqual([]);
    expect((await getDay(WED))!.routine_id).toBeNull();
  });

  it("a tap after the first add finished that replaces the plan keeps the Added marks, so nothing is added twice", async () => {
    const plan1 = { trainingDays: [WED], additions: [{ ...benchOn(WED), in_routine: false, also: [] }] };
    await savePlan(MON, plan1);
    await addToDay(WED, [benchOn(WED)], NOW);
    // The second tap's card still thought the plan was used up, so it saved its plan in place of the first.
    await savePlan(MON, { ...plan1, trainingDays: [WED, FRI] }, true);
    expect((await db.catch_up_weeks.get(MON))!.data.done).toEqual([`${WED}|bench`]);
    expect(await addToDay(WED, [benchOn(WED)], NOW)).toBe(`Already added to ${short(WED)}.`);
    expect(await listRoutines()).toHaveLength(1);
    expect((await db.catch_up_weeks.get(MON))!.data.added[WED].sets).toBe(2);
  });

  it("with a workout in progress, a double call adds each part once", async () => {
    await startWorkout({ name: "Now", exercises: [{ exercise_id: "hip-thrust", target_sets: 2 }] });
    const items = [
      { exercise_id: "hip-thrust", muscle: "Glutes" as const, date: WED, sets: 3, reason: "" },
      { exercise_id: "glute-bridge", muscle: "Glutes" as const, date: WED, sets: 2, reason: "" },
    ];
    const msgs = await Promise.all([addToDay(WED, items, NOW), addToDay(WED, items, NOW)]);
    expect(msgs).toEqual(["Added 5 sets to your current workout.", "Already added to your current workout."]);
    expect((await getActive())!.exercises.map((e) => [e.exercise_id, e.sets.length])).toEqual([["hip-thrust", 5], ["glute-bridge", 2]]);
    expect(await getDay(WED)).toBeUndefined();
    expect(await listRoutines()).toEqual([]);
  });

  it("a double tap on the day's Add plans one Catch up routine", async () => {
    await planGymDay();
    await renderCard();
    const button = within(plan()).getByRole("button", { name: "Add to next workout" });
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText(`Planned a catch-up workout on ${short(WED)}.`);
    await waitFor(async () => expect((await db.catch_up_weeks.get(MON))?.data.added[WED]).toBeDefined());
    expect((await listRoutines()).filter((r) => r.name === "Catch up")).toHaveLength(1);
    expect((await queued())["catch_up_weeks upsert"]).toBe(2);
  });

  it("has no AI step: no button, and the plan never calls the network", async () => {
    await planGymDay();
    await renderCard();
    expect(screen.queryByRole("button", { name: /AI/ })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("daysLeftKeys", () => {
  it("runs from today to the end of the week", () => {
    expect(daysLeftKeys(1, NOW)).toEqual(DAYS);
    expect(daysLeftKeys(0, NOW)).toEqual([WED, THU, FRI, "2026-10-17"]);
  });
});

describe("WeeklyGoalsCard month mode", () => {
  it("shows Monthly goals against a scaled target, with no catch-up plan", async () => {
    render(<WeeklyGoalsCard workouts={[]} mode="month" />);
    expect(await screen.findByRole("heading", { name: "Monthly goals" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Catch up" })).toBeNull();
    expect(screen.getByRole("link", { name: "Edit monthly goals" })).toHaveAttribute("href", "/coach?open=goals");
    expect((await screen.findAllByText(/^0\/(\d+)$/))[0].textContent).not.toBe("0/10");
  });
});

describe("closedDay", () => {
  it("closes today from 20:00 local time, unless a workout is in progress", () => {
    expect(closedDay(new Date(2026, 9, 14, 19, 59), false)).toBeUndefined();
    expect(closedDay(new Date(2026, 9, 14, 20, 0), false)).toBe(WED);
    expect(closedDay(new Date(2026, 9, 14, 23, 59), true)).toBeUndefined();
  });
});

describe("WeeklyGoalsCard muscle history", () => {
  const rowWorkout = (date: string, sets: number): WorkoutLite => ({ ...workoutOn(date), exercises: [{ exercise_id: "row", sets: Array.from({ length: sets }, () => ({ is_warmup: false })) as never }] });

  it("gives every muscle row a button that opens its sheet, and Close and Escape shut it", async () => {
    await saveGoals({ targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 10])) } });
    render(<WeeklyGoalsCard workouts={[]} />);
    await screen.findByRole("list", { name: "Primary muscles" });
    expect(screen.getByText("Tap a muscle to see past weeks")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /history$/ }).length).toBe(MUSCLE_GROUPS.length);
    // Compact rows as before the sheet: 28px tall, no chevron.
    const row = screen.getByRole("button", { name: "Back history" });
    expect(row).toHaveClass("h-7");
    expect(row).not.toHaveClass("min-h-11");
    expect(row.querySelector("svg")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back history" }));
    const sheet = screen.getByRole("dialog", { name: "Back history" });
    expect(await within(sheet).findByText("Sets per week · goal 10")).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back history" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows this muscle's past weeks with their dates against the goal", async () => {
    await saveGoals({ targets: { ...Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 10])), Back: 4 } });
    // Last week (Mon 5 - Sun 11 Oct) 5 sets, the week before 2.
    render(<WeeklyGoalsCard workouts={[rowWorkout("2026-10-06", 5), rowWorkout("2026-09-29", 2)]} />);
    await screen.findByRole("list", { name: "Primary muscles" });
    fireEvent.click(screen.getByRole("button", { name: "Back history" }));
    // Saved goals load after the first render (default targets until then): wait for Back's goal of 4.
    await within(screen.getByRole("dialog")).findByText("Sets per week · goal 4");
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByRole("button", { name: "5-11 Oct: 5 sets, met" })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "28 Sep - 4 Oct: 2 sets, missed" })).toBeInTheDocument();
    expect(sheet.getByText("Goal 4")).toBeInTheDocument();
  });

  it("shows a zero-goal muscle's weeks with no goal, met or missed", async () => {
    await saveGoals({ targets: { Back: 0 } });
    render(<WeeklyGoalsCard workouts={[rowWorkout("2026-10-06", 5)]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Back history" }));
    const sheet = within(screen.getByRole("dialog"));
    expect(await sheet.findByText("Sets per week · no goal")).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "5-11 Oct: 5 sets" })).toBeInTheDocument();
    expect(sheet.queryByText(/^Goal/)).toBeNull();
    expect(sheet.queryByText("Missed")).toBeNull();
    expect(sheet.getByText("weeks hit").previousElementSibling).toHaveTextContent("-");
  });
});

describe("WeeklyGoalsCard Primary and Secondary", () => {
  it("lists the primary muscles of the routines' exercises first, and every other muscle as secondary", async () => {
    await createRoutine({ name: "Push", favorite: false, exercises: [{ exercise_id: "bench", target_sets: 3, target_reps: "8-12" }] });
    render(<WeeklyGoalsCard workouts={[]} />);
    const primary = await screen.findByRole("list", { name: "Primary muscles" });
    expect(within(primary).getByText("Chest")).toBeInTheDocument();
    expect(within(primary).queryByText("Glutes")).toBeNull();
    expect(within(screen.getByRole("list", { name: "Secondary muscles" })).getByText("Glutes")).toBeInTheDocument();
  });

  it("lists every muscle as primary while no routine has an exercise", async () => {
    render(<WeeklyGoalsCard workouts={[]} />);
    const primary = await screen.findByRole("list", { name: "Primary muscles" });
    expect(within(primary).getByText("Glutes")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Secondary muscles" })).toBeNull();
  });
});
