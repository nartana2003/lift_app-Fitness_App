// @vitest-environment jsdom
// QA round 2: photo retry flow and wider auto-fill names.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { NewExerciseForm } from "@/components/NewExerciseForm";
import { guessExercise } from "@/lib/exerciseGuess";
import type { Exercise } from "@/lib/exercises";
import * as media from "@/lib/exerciseMedia";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
vi.mock("@/lib/catalogue", () => ({ loadCatalogue: async () => ({ list: [], byId: new Map() }) }));
vi.mock("@/components/routines/SaveFromLink", () => ({ fetchLinkDetails: async () => null, fetchLinkThumbnail: async () => null }));
vi.mock("@/lib/exerciseMedia", async (orig) => ({ ...(await orig<typeof import("@/lib/exerciseMedia")>()), shrinkPhoto: async () => PHOTO }));

const nameBox = () => screen.getByPlaceholderText("e.g. Lever Hip Abduction");
const create = () => screen.getByRole("button", { name: "Create exercise" });
const row = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });

async function setup() {
  const onCreated = vi.fn();
  render(<NewExerciseForm onCreated={onCreated} />);
  fireEvent.change(nameBox(), { target: { value: "Cable curl" } });
  fireEvent.blur(nameBox());
  await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
  fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [new File(["x"], "p.jpg", { type: "image/jpeg" })] } });
  await screen.findByRole("img", { name: "Your photo" });
  return onCreated;
}

beforeEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("photo retry flow", () => {
  it("fails twice in a row, then succeeds: still one exercise", async () => {
    vi.spyOn(media, "saveExerciseMedia").mockRejectedValueOnce(new Error("a")).mockRejectedValueOnce(new Error("b"));
    const onCreated = await setup();
    fireEvent.click(create());
    await screen.findByRole("alert");
    fireEvent.click(create());
    await waitFor(() => expect(create()).toBeEnabled());
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(await db.custom_exercises.count()).toBe(1);
    expect(await db.exercise_media.count()).toBe(1);
  });

  it("edits made after the failed photo save are saved too (name, type)", async () => {
    vi.spyOn(media, "saveExerciseMedia").mockRejectedValueOnce(new Error("a"));
    const onCreated = await setup();
    fireEvent.click(create());
    await screen.findByRole("alert");
    fireEvent.change(nameBox(), { target: { value: "Renamed curl" } });
    fireEvent.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const ex = (await db.custom_exercises.toArray())[0];
    expect(ex.name).toBe("Renamed curl");
  });

  it("the error message goes away once the photo is removed", async () => {
    vi.spyOn(media, "saveExerciseMedia").mockRejectedValueOnce(new Error("a"));
    await setup();
    fireEvent.click(create());
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: /Photo added/ }));
    expect(screen.queryByText(/photo is not/)).toBeNull();
  });
});

const catalogue = JSON.parse(readFileSync(join(__dirname, "../../public/exercises.json"), "utf8")) as Exercise[];
const g = (n: string) => guessExercise(n, catalogue);
const S = "strength";
// [name, category, a muscle that must be primary (or null = no guess is OK)]
const CASES: [string, string, string | null][] = [
  ["Bench press", S, "Chest"], ["Incline dumbbell press", S, "Chest"], ["Decline bench press", S, "Chest"],
  ["Cable crossover", S, "Chest"], ["Dumbbell flyes", S, "Chest"], ["Push-ups", S, "Chest"],
  ["Barbell back squat", S, "Quads"], ["Bulgarian split squat", S, "Quads"], ["Walking lunge", S, "Quads"],
  ["Romanian deadlift", S, "Hamstrings"], ["Lying leg curl", S, "Hamstrings"], ["Hip thrust", S, "Glutes"],
  ["Standing calf raise", S, "Calves"], ["Seated calf raise", S, "Calves"],
  ["Lat pulldown", S, "Lats"], ["Pull-ups", S, "Lats"], ["Seated cable row", S, "Back"], ["Bent over row", S, "Back"],
  ["T-bar row", S, "Back"], ["Dumbbell shrug", S, "Traps"],
  ["Overhead press", S, "Shoulders"], ["Dumbbell lateral raise", S, "Shoulders"], ["Face pull", S, "Shoulders"],
  ["Arnold press", S, "Shoulders"], ["Hammer curl", S, "Biceps"], ["Preacher curl", S, "Biceps"],
  ["Triceps pushdown", S, "Triceps"], ["Skull crushers", S, "Triceps"], ["Overhead triceps extension", S, "Triceps"],
  ["Close grip bench press", S, "Triceps"], ["Hanging leg raise", S, "Abs/Core"], ["Cable crunch", S, "Abs/Core"],
  ["Ab wheel", S, "Abs/Core"], ["Treadmill", "cardio", "Quads"], ["Running", "cardio", "Quads"],
  ["Stationary bike", "cardio", "Quads"], ["Rowing machine", "cardio", "Back"], ["Elliptical", "cardio", "Quads"],
  ["Stair climber", "cardio", "Quads"], ["Jump rope", "cardio", "Calves"], ["Swimming", "cardio", "Back"],
  ["Incline walk", "cardio", "Quads"], ["Assault bike", "cardio", "Quads"], ["Ski erg", "cardio", null],
  ["Box jumps", S, null], ["Burpees", S, null], ["Kettlebell swing", S, null], ["Sled push", S, null],
  ["Battle ropes", S, null], ["Leg extension", S, "Quads"], ["Pec deck", S, "Chest"], ["Hack squat", S, "Quads"],
];
describe("auto-fill on common names", () => {
  it.each(CASES)("%s", (name, cat, muscle) => {
    const r = g(name);
    if (!r) { expect(muscle, `no guess for ${name}`).toBeNull(); return; }
    expect(r.category).toBe(cat);
    if (muscle) expect(r.primary).toContain(muscle);
    expect(r.primary.filter((m) => r.secondary.includes(m))).toEqual([]);
  });
  it.each(["asdfgh", "Zzz", "My special thing", "123", "Joe's workout", "ñandú", "💪"])("nonsense %s gives no guess", (n) => {
    expect(g(n)).toBeNull();
  });
});

describe("grip is a modifier, not forearms", () => {
  it.each([["Wide grip pulldown", "Lats"], ["Reverse grip row", "Back"], ["Neutral grip pull up", "Lats"], ["Dumbbell flys", "Chest"]])("%s", (n, m) => {
    const r = g(n);
    if (r) expect(r.primary).toContain(m);
  });
});
