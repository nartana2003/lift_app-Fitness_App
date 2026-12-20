// @vitest-environment jsdom
// QA: the per-exercise overload suggestion is rule-based only (lib/overload.ts suggest()).
// Probes the card cases the builder's tests do not reach: the "Repeat last session" label on a
// real card, the lighter week that equals last time, cardio and first-time with a lighter week,
// lb display, and that no /api/ai/ request is ever made from the card.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type ActiveSet, type SetRow } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { restTimer } from "@/lib/restTimer";
import { saveSettings } from "@/lib/settings";
import { PLATEAU_APPLIED_KEY } from "@/lib/lighterWeek";
import { ExerciseCard } from "@/components/workout/ExerciseCard";

// The last session was 3 days ago: the suggestion treats 14+ days as time off, so history stays recent.
const LAST_START = new Date(Date.now() - 3 * 864e5).toISOString();
const LAST_END = new Date(Date.now() - 3 * 864e5 + 3600e3).toISOString();

const info = (id: string, equipment: string, category = "strength"): Exercise => ({
  id,
  name: id,
  muscle_groups: ["Chest"],
  secondary_groups: [],
  equipment: equipment as Exercise["equipment"],
  category: category as Exercise["category"],
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
});

const set = (id: string, over: Partial<ActiveSet> = {}): ActiveSet => ({
  id,
  reps: "",
  weight: "",
  is_warmup: false,
  rir: null,
  done: false,
  ...over,
});

async function seedActive(exerciseId: string, sets: ActiveSet[], target_reps = "8-12") {
  await db.active.put({
    key: "active",
    id: "w-live",
    started_at: new Date().toISOString(),
    routine_id: null,
    name: null,
    exercises: [{ id: "card-1", exercise_id: exerciseId, sets, target_reps }],
  });
}

async function seedLast(exerciseId: string, rows: Partial<SetRow>[]) {
  await db.workouts.put({ id: "w-old", started_at: LAST_START, ended_at: LAST_END, notes: null, routine_id: null });
  await db.workout_exercises.put({ id: "we-old", workout_id: "w-old", exercise_id: exerciseId, position: 0 });
  await db.sets.bulkPut(
    rows.map((r, i) => ({
      id: `s-old-${i}`,
      workout_exercise_id: "we-old",
      set_no: i + 1,
      reps: 0,
      weight: 0,
      is_warmup: false,
      rir: null,
      completed_at: LAST_END,
      ...r,
    })),
  );
}

/** One more finished session `daysAgo` days back, for history beyond the last session. */
async function seedEarlier(exerciseId: string, daysAgo: number, rows: Partial<SetRow>[]) {
  const at = new Date(Date.parse(LAST_START) - daysAgo * 864e5).toISOString();
  const w = `w-${daysAgo}`;
  await db.workouts.put({ id: w, started_at: at, ended_at: at, notes: null, routine_id: null });
  await db.workout_exercises.put({ id: `we-${daysAgo}`, workout_id: w, exercise_id: exerciseId, position: 0 });
  await db.sets.bulkPut(
    rows.map((r, i) => ({ id: `s-${daysAgo}-${i}`, workout_exercise_id: `we-${daysAgo}`, set_no: i + 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: at, ...r })),
  );
}

async function startLighterWeek(exerciseId: string, deload_weight: number | null) {
  await db.meta.put({
    key: PLATEAU_APPLIED_KEY,
    value: {
      [exerciseId]: {
        kind: "deload",
        headline: "Take a lighter week",
        applied_at: new Date(Date.now() - 864e5).toISOString(),
        until: new Date(Date.now() + 6 * 864e5).toISOString(),
        deload_percent: 60,
        deload_weight,
      },
    },
  });
}

function Harness({ ex }: { ex: Exercise }) {
  const w = useLiveQuery(() => db.active.get("active"), []);
  const card = w?.exercises[0];
  return card ? <ExerciseCard ex={card} info={ex} onPr={() => {}} startOpen /> : null;
}

const liveSets = async () => (await db.active.get("active"))!.exercises[0].sets;
const settle = () => new Promise((r) => setTimeout(r, 30));
const aiCalls = (f: ReturnType<typeof vi.fn>) =>
  f.mock.calls.filter(([u]) => String(u instanceof Request ? u.url : u).includes("/api/ai/"));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  restTimer.stop();
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("QA overload: the removed AI route is gone and not referenced by the card", () => {
  it("has no route folder, lib file or prompt, and the card source names no /api/ai/ path", () => {
    const root = resolve(__dirname, "../../..");
    expect(existsSync(resolve(root, "app/api/ai/overload-suggestion"))).toBe(false);
    expect(existsSync(resolve(root, "lib/ai/overload-suggestion.ts"))).toBe(false);
    expect(existsSync(resolve(root, "prompts/overload-suggestion.md"))).toBe(false);
    const src = readFileSync(resolve(root, "components/workout/ExerciseCard.tsx"), "utf8");
    expect(src).not.toMatch(/\/api\/ai\//);
  });
});

describe("QA overload: bodyweight past the top of the range", () => {
  const PUSHUP = info("Pushups", "Body Only");

  it("bodyweight 3x13 over an 8-12 range: always gets a target of 14, never a repeat of last time", async () => {
    await seedLast("Pushups", [{ reps: 13 }, { reps: 13 }, { reps: 13 }]);
    await seedActive("Pushups", [set("a"), set("b"), set("c")]);
    render(<Harness ex={PUSHUP} />);
    expect(await screen.findByText(/^Last time: 3×13/)).toBeInTheDocument();
    const use = await screen.findByRole("button", { name: /Use suggestion: 3×14 @ 0kg/ });
    expect(screen.getByText("Suggestion")).toBeInTheDocument();
    expect(screen.queryByText("Repeat last session")).toBeNull();
    fireEvent.click(use);
    await waitFor(async () => expect((await liveSets()).every((s) => s.reps === 14)).toBe(true));
    expect(aiCalls(fetchMock)).toHaveLength(0);
  });

  it("bodyweight 3x10 in range: shows add-a-rep 3x11 and tapping fills reps", async () => {
    await seedLast("Pushups", [{ reps: 10 }, { reps: 10 }, { reps: 10 }]);
    await seedActive("Pushups", [set("a"), set("b"), set("c")]);
    render(<Harness ex={PUSHUP} />);
    fireEvent.click(await screen.findByRole("button", { name: /Use suggestion: 3×11 @ 0kg/ }));
    await waitFor(async () => expect((await liveSets()).every((s) => s.reps === 11)).toBe(true));
    expect(aiCalls(fetchMock)).toHaveLength(0);
  });
});

describe("QA overload: lighter week", () => {
  const BENCH = info("bench", "Barbell");

  it("a lighter-week target equal to last session (3x8 @ 60) shows as Repeat last session and still fills the sets", async () => {
    await seedLast("bench", [{ reps: 8, weight: 60 }, { reps: 8, weight: 60 }, { reps: 8, weight: 60 }]);
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    await startLighterWeek("bench", 60);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByText("Last time: 3×8 @ 60kg")).toBeInTheDocument();
    const btn = await screen.findByRole("button", { name: "Repeat last session: 3×8 @ 60kg" });
    expect(btn).toHaveTextContent("Use");
    expect(screen.getByText("Repeat last session")).toBeInTheDocument();
    expect(screen.getByText("3×8 @ 60kg")).toBeInTheDocument();
    expect(screen.queryByText("Suggestion")).toBeNull();
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
    fireEvent.click(btn);
    await waitFor(async () => expect((await liveSets()).every((s) => s.weight === 60 && s.reps === 8)).toBe(true));
    // Applied: the card is gone.
    expect(screen.queryByText("Repeat last session")).toBeNull();
    expect(screen.queryByRole("button", { name: /Repeat last session/ })).toBeNull();
  });

  it("the repeat label compares the shown set count: 2 sets today against 3 last time is a plain suggestion", async () => {
    await seedLast("bench", [{ reps: 8, weight: 60 }, { reps: 8, weight: 60 }, { reps: 8, weight: 60 }]);
    await seedActive("bench", [set("a"), set("b")]);
    await startLighterWeek("bench", 60);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 2×8 @ 60kg" })).toBeInTheDocument();
    expect(screen.getByText("Suggestion")).toBeInTheDocument();
    expect(screen.queryByText("Repeat last session")).toBeNull();
  });

  it("the repeat label goes away once every set is done", async () => {
    await seedLast("bench", [{ reps: 8, weight: 60 }]);
    await seedActive("bench", [set("a", { weight: 60, reps: 8, done: true })]);
    await startLighterWeek("bench", 60);
    render(<Harness ex={BENCH} />);
    await screen.findByText("Last time: 1×8 @ 60kg");
    await settle();
    expect(screen.queryByText("Repeat last session")).toBeNull();
  });

  it("a lighter week on a first-time exercise shows nothing (no last session to scale)", async () => {
    await seedActive("bench", [set("a")]);
    await startLighterWeek("bench", 60);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByText("First time — set a baseline")).toBeInTheDocument();
    await settle();
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
  });

  it("a lighter week for another exercise leaves this card on the normal suggestion", async () => {
    await seedLast("bench", [{ reps: 12, weight: 100 }, { reps: 12, weight: 100 }, { reps: 12, weight: 100 }]);
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    await startLighterWeek("squat", 60);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByRole("button", { name: /Use suggestion: 3×8 @ 102\.5kg/ })).toBeInTheDocument();
  });
});

describe("QA overload: cardio", () => {
  it("cardio with history and Suggestions on shows no suggestion and makes no AI request", async () => {
    await saveSettings({ suggestions: true });
    await seedLast("Recumbent_Bike", [{ duration_sec: 1200, distance_km: 6.2 }]);
    await seedActive("Recumbent_Bike", [set("a")], "20 min");
    render(<Harness ex={info("Recumbent_Bike", "Machine/Cable", "cardio")} />);
    await screen.findByText(/Last time/);
    await settle();
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
    expect(screen.queryByText("Suggestion")).toBeNull();
    expect(aiCalls(fetchMock)).toHaveLength(0);
  });
});

describe("QA overload: units, offline and setting", () => {
  const BENCH = info("bench", "Barbell");
  const last3x12 = [{ reps: 12, weight: 60 }, { reps: 12, weight: 60 }, { reps: 12, weight: 60 }];

  it("in lb the suggestion is shown in lb and tapping stores the kg target", async () => {
    await saveSettings({ unit: "lb" });
    await seedLast("bench", last3x12);
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    render(<Harness ex={BENCH} />);
    const btn = await screen.findByRole("button", { name: /Use suggestion: 3×8 @ .*lb/ });
    fireEvent.click(btn);
    await waitFor(async () => expect((await liveSets()).every((s) => s.weight === 62.5 && s.reps === 8)).toBe(true));
  });

  it("with the network throwing, the suggestion still shows and applies, and no request is tried", async () => {
    fetchMock.mockImplementation(async () => {
      throw new TypeError("Failed to fetch");
    });
    await seedLast("bench", last3x12);
    // A ticked working set collapses the suggestion to a line with no Use, so every working set here is still to do.
    await seedActive("bench", [set("a", { is_warmup: true, weight: 40, reps: 10 }), set("b"), set("c")]);
    render(<Harness ex={BENCH} />);
    fireEvent.click(await screen.findByRole("button", { name: /Use suggestion: 2×8 @ 62\.5kg/ }));
    await waitFor(async () => expect((await liveSets())[1]).toMatchObject({ weight: 62.5, reps: 8 }));
    const s = await liveSets();
    expect(s[0]).toMatchObject({ weight: 40, reps: 10 }); // warm-up untouched
    expect(s[2]).toMatchObject({ weight: 62.5, reps: 8 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("turning Suggestions off while the card is open hides it live, with no request either way", async () => {
    await seedLast("bench", last3x12);
    await seedActive("bench", [set("a")]);
    render(<Harness ex={BENCH} />);
    await screen.findByRole("button", { name: /Use suggestion: 1×8 @ 62\.5kg/ });
    await saveSettings({ suggestions: false });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull());
    expect(screen.getByText("Last time: 3×12 @ 60kg")).toBeInTheDocument();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("QA overload: the card reads the last sessions, not only the last one", () => {
  const BENCH = info("bench", "Barbell");
  const missed = (weight: number) => [{ reps: 7, weight }, { reps: 7, weight }, { reps: 7, weight }];

  it("one miss holds the weight", async () => {
    await seedLast("bench", missed(80));
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 80kg" })).toBeInTheDocument();
  });

  it("two misses in a row drop about 5%", async () => {
    await seedEarlier("bench", 3, missed(80));
    await seedLast("bench", missed(80));
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 75kg" })).toBeInTheDocument();
    expect(screen.getByText("Last time: 3×7 @ 80kg")).toBeInTheDocument();
  });

  it("a miss in 2 of the last 3 sessions drops about 5%, even with a good session between", async () => {
    await seedEarlier("bench", 6, missed(80));
    await seedEarlier("bench", 3, [{ reps: 9, weight: 80 }, { reps: 9, weight: 80 }, { reps: 9, weight: 80 }]);
    await seedLast("bench", missed(80));
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 75kg" })).toBeInTheDocument();
  });

  it("a last session 4 weeks ago starts at about 90% (the card passes the session dates)", async () => {
    await seedEarlier("bench", 25, [{ reps: 10, weight: 100 }, { reps: 10, weight: 100 }, { reps: 10, weight: 100 }]);
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByText("Last time: 3×10 @ 100kg")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 90kg" })).toBeInTheDocument();
  });

  it("a logged RIR with reps to spare adds weight from inside the range", async () => {
    await seedLast("bench", [{ reps: 10, weight: 80, rir: 4 }, { reps: 10, weight: 80, rir: 3 }, { reps: 10, weight: 80, rir: 3 }]);
    await seedActive("bench", [set("a"), set("b"), set("c")]);
    render(<Harness ex={BENCH} />);
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 82.5kg" })).toBeInTheDocument();
  });
});
