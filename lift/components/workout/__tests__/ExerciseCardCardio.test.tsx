// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type ActiveSet, type SetRow } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import type { AnyPrType } from "@/lib/prs";
import { restTimer } from "@/lib/restTimer";
import { saveSettings } from "@/lib/settings";
import { ExerciseCard } from "@/components/workout/ExerciseCard";

const BIKE = "Recumbent_Bike";
const CARD_ID = "card-1";

const bike: Exercise = {
  id: BIKE,
  name: "Recumbent Bike",
  muscle_groups: ["Quads"],
  secondary_groups: [],
  equipment: "Machine/Cable",
  category: "cardio",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
};

const set = (id: string, over: Partial<ActiveSet> = {}): ActiveSet => ({ id, reps: "", weight: "", is_warmup: false, rir: null, done: false, ...over });

async function seedActive(sets: ActiveSet[]) {
  await db.active.put({ key: "active", id: "w-live", started_at: "2026-12-01T09:00:00.000Z", routine_id: null, name: null, exercises: [{ id: CARD_ID, exercise_id: BIKE, sets }] });
}

/** Last session: 20:00 and 6.2 km, ticked. */
async function seedHistory(row: Partial<SetRow> = { duration_sec: 1200, distance_km: 6.2 }) {
  await db.workouts.put({ id: "w-old", started_at: "2026-11-20T09:00:00.000Z", ended_at: "2026-11-20T10:00:00.000Z", notes: null, routine_id: null });
  await db.workout_exercises.put({ id: "we-old", workout_id: "w-old", exercise_id: BIKE, position: 0 });
  await db.sets.put({ id: "s-old", workout_exercise_id: "we-old", set_no: 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: "2026-11-20T10:00:00.000Z", ...row });
}

const liveSets = async () => (await db.active.get("active"))!.exercises[0].sets;

function Harness({ onPr, startOpen = true }: { onPr: (name: string, prs: AnyPrType[]) => void; startOpen?: boolean }) {
  const w = useLiveQuery(() => db.active.get("active"), []);
  const ex = w?.exercises[0];
  return ex ? <ExerciseCard ex={ex} info={bike} onPr={onPr} startOpen={startOpen} /> : null;
}

function renderCard(startOpen = true) {
  const onPr = vi.fn();
  render(<Harness onPr={onPr} startOpen={startOpen} />);
  return onPr;
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  restTimer.stop();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("cardio card", () => {
  it("shows Time and Km columns instead of kg and reps, and last time as time and distance", async () => {
    await seedHistory();
    await seedActive([set("a")]);
    renderCard();
    expect(await screen.findByText("Last time: 20:00, 6.2 km")).toBeInTheDocument();
    expect(screen.getByText("Time")).toBeInTheDocument();
    expect(screen.getByText("Km")).toBeInTheDocument();
    expect(screen.queryByText("Reps")).not.toBeInTheDocument();
    expect(screen.queryByText("kg")).not.toBeInTheDocument();
    // Previous column: last time's time.
    expect(screen.getByText("20:00")).toBeInTheDocument();
    expect(screen.getByLabelText("Time, set 1")).toHaveAttribute("placeholder", "20:00");
    expect(screen.getByLabelText("Km, set 1")).toHaveAttribute("placeholder", "6.2");
  });

  it("shows a distance-only last time in Previous, and older kg x reps cardio as it was", async () => {
    await seedHistory({ duration_sec: null, distance_km: 3 });
    await seedActive([set("a")]);
    renderCard();
    expect(await screen.findByText("Last time: 3 km")).toBeInTheDocument();
    expect(screen.getAllByText("3 km").length).toBeGreaterThan(0);
  });

  it("older cardio logged as kg x reps still shows", async () => {
    await seedHistory({ reps: 20, weight: 5 });
    await seedActive([set("a")]);
    renderCard();
    expect(await screen.findByText(/^Last time: 1×20 @ 5/)).toBeInTheDocument();
    expect(screen.getByText("5×20")).toBeInTheDocument();
  });

  it("play starts the stopwatch inside the time box and stop fills the time", async () => {
    await seedActive([set("a")]);
    renderCard();
    const play = await screen.findByRole("button", { name: "Start timer, set 1" });
    fireEvent.click(play);
    const stop = await screen.findByRole("button", { name: "Stop timer, set 1" });
    expect(stop).toHaveAttribute("aria-pressed", "true");
    expect(stop.parentElement!.className).toContain("bg-accent");
    expect(stop.parentElement!.className).toContain("text-accent-ink");
    expect(screen.getByRole("timer", { name: "Time, set 1, running" })).toHaveTextContent(/^0:0\d$/);
    expect((await liveSets())[0].timer_from).toEqual(expect.any(Number));
    // The stored start time drives the display: move it back 75 s, as if time had passed.
    await db.active.put({ ...(await db.active.get("active"))!, exercises: [{ id: CARD_ID, exercise_id: BIKE, sets: [{ ...(await liveSets())[0], timer_from: Date.now() - 75_000 }] }] });
    await waitFor(() => expect(screen.getByRole("timer")).toHaveTextContent(/^1:1\d$/));
    fireEvent.click(screen.getByRole("button", { name: "Stop timer, set 1" }));
    await waitFor(async () => expect((await liveSets())[0].duration_sec).toBeGreaterThanOrEqual(75));
    expect(await screen.findByRole("button", { name: "Start timer, set 1" })).toBeInTheDocument();
    expect((screen.getByLabelText("Time, set 1") as HTMLInputElement).value).toMatch(/^1:1\d$/);
  });

  it("the time can be typed by hand", async () => {
    await seedActive([set("a")]);
    renderCard();
    const input = await screen.findByLabelText("Time, set 1");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "2000" } });
    fireEvent.blur(input);
    await waitFor(async () => expect((await liveSets())[0].duration_sec).toBe(1200));
    expect(input).toHaveValue("20:00");
    // Text it cannot read goes back to the saved time; letters are not taken.
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "abc" } });
    expect(input).toHaveValue("20:00");
    fireEvent.change(input, { target: { value: "10:75" } });
    fireEvent.blur(input);
    // The card redraws with the saved time a moment after it is stored.
    await waitFor(() => expect(input).toHaveValue("20:00"));
    expect((await liveSets())[0].duration_sec).toBe(1200);
  });

  it("km is optional and accepts decimals", async () => {
    await seedActive([set("a")]);
    renderCard();
    const km = await screen.findByLabelText("Km, set 1");
    fireEvent.focus(km);
    fireEvent.change(km, { target: { value: "6," } });
    expect(km).toHaveValue("6.");
    fireEvent.change(km, { target: { value: "6.25" } });
    await waitFor(async () => expect((await liveSets())[0].distance_km).toBe(6.25));
    fireEvent.change(km, { target: { value: "6.255" } });
    expect(km).toHaveValue("6.25");
  });

  it("ticking does not start the rest timer and there is no suggestion or effort prompt", async () => {
    await saveSettings({ rirPrompt: true, suggestions: true });
    await seedHistory();
    await seedActive([set("a", { duration_sec: 1300 })]);
    const onPr = renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Complete set" }));
    await waitFor(async () => expect((await liveSets())[0].done).toBe(true));
    expect(restTimer.get()).toBeNull();
    expect(screen.queryByText("Suggestion")).not.toBeInTheDocument();
    expect(screen.queryByText("How many more reps could you have done?")).not.toBeInTheDocument();
    await waitFor(() => expect(onPr).toHaveBeenCalledWith("Recumbent Bike", ["duration"]));
    // A ticked set cannot start the stopwatch.
    expect(screen.getByRole("button", { name: "Start timer, set 1" })).toBeDisabled();
  });

  it("ticking while the stopwatch runs stops it and keeps the time", async () => {
    await seedActive([set("a", { timer_from: Date.now() - 30_000 })]);
    renderCard(false);
    // A card with a running stopwatch opens on its own.
    expect(await screen.findByRole("button", { name: "Stop timer, set 1" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Complete set" }));
    await waitFor(async () => expect((await liveSets())[0]).toMatchObject({ done: true }));
    const s = (await liveSets())[0];
    expect(s.duration_sec).toBeGreaterThanOrEqual(30);
    expect(s.timer_from).toBeUndefined();
  });

  it("Start shows the right time at once, even when the card was drawn long before", async () => {
    await seedActive([set("a", { duration_sec: 300 })]);
    renderCard();
    const play = await screen.findByRole("button", { name: "Start timer, set 1" });
    // An hour passes with the card on screen, then play: it carries on from 5:00, never a stale value.
    const real = Date.now.bind(Date);
    const later = vi.spyOn(Date, "now").mockImplementation(() => real() + 3_600_000);
    fireEvent.click(play);
    const timer = await screen.findByRole("timer");
    expect(timer).toHaveTextContent(/^5:0\d$/);
    later.mockRestore();
  });

  it("has no Rest timer option (cardio starts no rest timer)", async () => {
    await seedActive([set("a")]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Options" }));
    expect(await screen.findByRole("button", { name: "Swap exercise" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Rest timer" })).not.toBeInTheDocument();
    expect(screen.queryByText("Rest timer")).not.toBeInTheDocument();
  });

  it("the running time keeps ticking from the stored start time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await seedActive([set("a", { timer_from: Date.now() })]);
    renderCard();
    const timer = await screen.findByRole("timer");
    expect(timer).toHaveTextContent(/^0:0\d$/);
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    await waitFor(() => expect(screen.getByRole("timer")).toHaveTextContent(/0:0[3-4]/));
  });
});

describe("the user's own exercise", () => {
  const MINE = "custom-rower";
  const mine = (category: string): Exercise => ({ ...bike, id: MINE, name: "My rower", category });

  function MineHarness({ info, onPr }: { info: Exercise; onPr: (name: string, prs: AnyPrType[]) => void }) {
    const w = useLiveQuery(() => db.active.get("active"), []);
    const ex = w?.exercises[0];
    return ex ? <ExerciseCard ex={ex} info={info} onPr={onPr} startOpen /> : null;
  }

  async function seedMine(category: string, sets: ActiveSet[]) {
    await db.custom_exercises.put({ ...mine(category), muscle_groups: ["Quads"], custom: true });
    await db.active.put({ key: "active", id: "w-live", started_at: "2026-12-01T09:00:00.000Z", routine_id: null, name: null, exercises: [{ id: CARD_ID, exercise_id: MINE, sets }] });
  }

  it("saved as cardio logs time and km, with no rest timer, suggestion or effort prompt", async () => {
    await saveSettings({ rirPrompt: true, suggestions: true });
    await seedMine("cardio", [set("a", { duration_sec: 900, distance_km: 3 })]);
    render(<MineHarness info={mine("cardio")} onPr={vi.fn()} />);
    expect(await screen.findByLabelText("Time, set 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Km, set 1")).toBeInTheDocument();
    expect(screen.queryByText("Reps")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Complete set" }));
    await waitFor(async () => expect((await liveSets())[0]).toMatchObject({ done: true, duration_sec: 900, distance_km: 3 }));
    expect(restTimer.get()).toBeNull();
    expect(screen.queryByText("How many more reps could you have done?")).not.toBeInTheDocument();
  });

  it("saved as strength still logs kg and reps and starts the rest timer (regression)", async () => {
    await seedMine("strength", [set("a", { weight: 20, reps: 10 })]);
    render(<MineHarness info={mine("strength")} onPr={vi.fn()} />);
    expect(await screen.findByText("Reps")).toBeInTheDocument();
    expect(screen.queryByLabelText("Time, set 1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Complete set" }));
    await waitFor(async () => expect((await liveSets())[0].done).toBe(true));
    expect(restTimer.get()).not.toBeNull();
  });
});

describe("cardio target from a routine", () => {
  it("shows the minutes as the empty time box's placeholder, ahead of last time", async () => {
    await seedHistory();
    await seedActive([set("a")]);
    const w = (await db.active.get("active"))!;
    w.exercises[0].target_reps = "35 min";
    await db.active.put(w);
    renderCard();
    const time = await screen.findByLabelText("Time, set 1");
    expect(time).toHaveAttribute("placeholder", "35:00");
    expect(time).toHaveValue("");
  });
});
