// @vitest-environment jsdom
// Cardio shows minutes, not sets x reps, wherever a routine target appears.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { createRoutine, getRoutine, listRoutines } from "@/lib/routines";
import { parsePlan } from "@/components/routines/GeneratePlan";
import { parseImport, ROUTE, SaveFromLink, saveRoutineFromLink } from "@/components/routines/SaveFromLink";
import { RoutineEditor } from "@/components/routines/RoutineEditor";
import { SaveRoutineSheet } from "@/components/routines/SaveRoutineSheet";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/routines/new",
  useSearchParams: () => new URLSearchParams(),
}));

const BIKE = "Recumbent_Bike";
const ex = (id: string, name: string): Exercise => ({
  id,
  name,
  muscle_groups: ["Quads"],
  secondary_groups: [],
  equipment: "Machine/Cable",
  category: id === BIKE ? "cardio" : "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
});
const CATALOGUE = [ex(BIKE, "Recumbent Bike"), ex("bench", "Bench Press")];

vi.mock("@/lib/catalogue", () => ({
  loadCatalogue: async () => CATALOGUE,
  useCatalogue: () => ({ loading: false, exercises: CATALOGUE, get: (id: string) => CATALOGUE.find((e) => e.id === id) }),
}));
vi.mock("@/components/workout/ExercisePicker", () => ({
  ExercisePicker: ({ onAdd }: { onAdd: (ids: string[]) => void }) => <button onClick={() => onAdd([BIKE, "bench"])}>Pick both</button>,
}));
// Replacing an exercise: pick the other one.
vi.mock("@/components/coach/ReplaceSheet", () => ({
  ReplaceSheet: ({ current, onPick }: { current: Exercise; onPick: (e: Exercise) => void }) => (
    <button onClick={() => onPick(CATALOGUE.find((e) => e.id !== current.id)!)}>Replace it</button>
  ),
}));

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(cleanup);

const rows = () => screen.getAllByRole("listitem");
const minutes = () => screen.getByLabelText("Minutes for Recumbent Bike") as HTMLInputElement;

describe("routine editor", () => {
  const open = () => {
    render(<RoutineEditor />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add exercise" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick both" }));
    fireEvent.change(screen.getByPlaceholderText("Routine name (e.g. Push day)"), { target: { value: "Mix" } });
  };
  const save = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create routine" }));
    await waitFor(async () => expect(await listRoutines()).toHaveLength(1));
    return (await listRoutines())[0].exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps]);
  };

  it("gives cardio a minutes box and strength sets and reps", async () => {
    open();
    expect(minutes().value).toBe("20");
    expect(within(rows()[0]).queryByText("Sets")).toBeNull();
    expect(within(rows()[1]).getByText("Sets")).toBeTruthy();
    expect(within(rows()[1]).getByText("Reps")).toBeTruthy();
    fireEvent.change(minutes(), { target: { value: "4a5" } });
    expect(minutes().value).toBe("45");
    expect(await save()).toEqual([[BIKE, 1, "45 min"], ["bench", 3, "8-12"]]);
  });

  it("saves an emptied minutes box as 20 min", async () => {
    open();
    fireEvent.change(minutes(), { target: { value: "" } });
    expect(minutes().value).toBe("");
    expect((await save())[0]).toEqual([BIKE, 1, "20 min"]);
  });

  it("changes the inputs when an exercise is replaced by the other kind", () => {
    render(<RoutineEditor initialExercises={[{ exercise_id: BIKE, target_sets: 1, target_reps: "30 min" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Options for Recumbent Bike" }));
    fireEvent.click(screen.getByRole("button", { name: "Replace it" }));
    expect(within(rows()[0]).getAllByRole("textbox").map((i) => (i as HTMLInputElement).value)).toEqual(["3", "8-12"]);
    fireEvent.click(screen.getByRole("button", { name: "Options for Bench Press" }));
    fireEvent.click(screen.getByRole("button", { name: "Replace it" }));
    expect(minutes().value).toBe("20");
  });

  it("opens an older 3 x 8-12 cardio entry as 20 minutes", async () => {
    const id = await createRoutine({ name: "Old", exercises: [{ exercise_id: BIKE }] });
    const [row] = (await getRoutine(id))!.exercises;
    await db.routine_exercises.put({ ...row, target_sets: 3, target_reps: "8-12" });
    render(<RoutineEditor routineId={id} initialName="Old" initialExercises={[{ exercise_id: BIKE, target_sets: 3, target_reps: "8-12" }]} />);
    expect(minutes().value).toBe("20");
  });
});

describe("save as routine sheet", () => {
  it("shows minutes for cardio and sets x reps for strength", () => {
    render(<SaveRoutineSheet onClose={() => {}} exercises={[{ exercise_id: BIKE, target_sets: 3, target_reps: "8-12" }, { exercise_id: "bench" }]} />);
    expect(rows().map((li) => li.textContent)).toEqual(["Recumbent Bike20 min", "Bench Press3 × 8-12"]);
  });
});

describe("generated and imported routines", () => {
  const known = () => true;

  it("parsePlan reads cardio minutes and keeps strength as before", () => {
    const days = parsePlan(
      { plan: { days: [{ name: "A", muscles: ["Quads"], exercises: [{ exercise_id: BIKE, target_sets: 3, target_reps: "30 min" }, { exercise_id: "bench", target_sets: 4, target_reps: "junk" }] }] } },
      known,
    )!;
    expect(days[0].exercises).toEqual([
      { exercise_id: BIKE, target_sets: 1, target_reps: "30 min" },
      { exercise_id: "bench", target_sets: 4, target_reps: "8-12" },
    ]);
  });

  it("parseImport and saving keep the minutes", async () => {
    const item = (exercise_id: string, target_reps: unknown) => ({ exercise_id, name: exercise_id, muscle_groups: [], equipment: "Other", target_sets: 3, target_reps });
    const r = parseImport({ name: "N", exercises: [item(BIKE, "15 min")] }, known)!;
    expect(r.exercises[0]).toMatchObject({ target_sets: 1, target_reps: "15 min" });
    expect(parseImport({ exercises: [item(BIKE, 4)] }, known)!.exercises[0].target_reps).toBe("20 min");
    await saveRoutineFromLink({ name: "N", notes: null, url: "https://www.tiktok.com/@a/video/1", platform: "tiktok", exercises: r.exercises });
    expect((await listRoutines())[0].exercises[0]).toMatchObject({ target_sets: 1, target_reps: "15 min" });
  });
});

describe("Save from link review", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("edits cardio minutes, not sets and reps, and saves them", async () => {
    const item = (exercise_id: string, name: string, target_reps: string) => ({ exercise_id, name, custom: false, muscle_groups: ["Quads"], equipment: "Other", target_sets: 3, target_reps, source: "ai" });
    const body = { name: "Ride", platform: "tiktok", notes: null, adjusted: 0, exercises: [item(BIKE, "Recumbent Bike", "15 min"), item("bench", "Bench Press", "8")] };
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => new Response(JSON.stringify(String(url) === ROUTE ? body : {}), { status: 200, headers: { "content-type": "application/json" } })));
    render(<SaveFromLink />);
    fireEvent.click(screen.getByRole("button", { name: "Paste link" }));
    fireEvent.change(screen.getByLabelText("Video link"), { target: { value: "https://www.tiktok.com/@coach/video/123" } });
    fireEvent.change(screen.getByLabelText("Caption"), { target: { value: "bike 15 min then bench 3x8" } });
    fireEvent.click(screen.getByRole("button", { name: "Read workout" }));
    const box = (await screen.findByLabelText("Minutes for Recumbent Bike")) as HTMLInputElement;
    expect(box.value).toBe("15");
    expect(screen.queryByLabelText("Sets for Recumbent Bike")).toBeNull();
    expect(screen.getByLabelText("Sets for Bench Press")).toBeTruthy();
    fireEvent.change(box, { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Save routine" }));
    await waitFor(async () => expect(await listRoutines()).toHaveLength(1));
    expect((await listRoutines())[0].exercises.map((e) => [e.target_sets, e.target_reps])).toEqual([[1, "25 min"], [3, "8"]]);
  });
});
