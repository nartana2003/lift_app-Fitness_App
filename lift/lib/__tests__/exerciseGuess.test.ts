import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Exercise } from "../exercises";
import { guessExercise, guessFromCatalogue, guessFromRules } from "../exerciseGuess";

const ex = (over: Partial<Exercise>): Exercise => ({
  id: "x",
  name: "x",
  muscle_groups: [],
  secondary_groups: [],
  equipment: "Other",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
  ...over,
});

const thrust = ex({ id: "Barbell_Hip_Thrust", name: "Barbell Hip Thrust", category: "powerlifting", muscle_groups: ["Glutes"], secondary_groups: ["Calves", "Hamstrings"], equipment: "Barbell" });
const bike = ex({ id: "Recumbent_Bike", name: "Recumbent Bike", category: "cardio", muscle_groups: ["Quads"], secondary_groups: ["Glutes", "Quads"], equipment: "Machine/Cable" });
const stretch = ex({ id: "Stretch", name: "Cat Stretch", category: "stretching" });

describe("guessFromCatalogue", () => {
  it("matches a catalogue name in any case, word order, punctuation or plural", () => {
    const want = { category: "strength", primary: ["Glutes"], secondary: ["Calves", "Hamstrings"], equipment: "Barbell" };
    expect(guessFromCatalogue("barbell hip thrust", [thrust])).toEqual(want);
    expect(guessFromCatalogue("  Hip-Thrusts, barbell ", [thrust])).toEqual(want);
  });

  it("keeps cardio as cardio and never lists a primary muscle as secondary", () => {
    expect(guessFromCatalogue("Recumbent bike", [bike])).toEqual({ category: "cardio", primary: ["Quads"], secondary: ["Glutes"], equipment: "Machine/Cable" });
  });

  it("does not match a partial name, an empty name or an entry with no muscles", () => {
    expect(guessFromCatalogue("hip thrust", [thrust])).toBeNull();
    expect(guessFromCatalogue("  ", [thrust])).toBeNull();
    expect(guessFromCatalogue("Cat stretch", [stretch])).toBeNull();
  });

  it("does not change the catalogue entry it copies from", () => {
    const g = guessFromCatalogue("Barbell Hip Thrust", [thrust])!;
    g.primary.push("Chest");
    expect(thrust.muscle_groups).toEqual(["Glutes"]);
  });

  it("finds real catalogue exercises", () => {
    const list = JSON.parse(readFileSync(join(__dirname, "../../public/exercises.json"), "utf8")) as Exercise[];
    expect(guessFromCatalogue("dumbbell bench press", list)).toMatchObject({ category: "strength", primary: ["Chest"], equipment: "Dumbbell" });
    const rower = list.find((e) => e.id === "Rowing_Stationary")!;
    expect(guessFromCatalogue(rower.name.toUpperCase(), list)?.category).toBe("cardio");
  });
});

describe("guessFromRules", () => {
  it.each([
    ["Rowing machine", "cardio", ["Back", "Quads"], "Machine/Cable"],
    ["Treadmill walk", "cardio", ["Quads", "Hamstrings"], "Machine/Cable"],
    ["Morning run", "cardio", ["Quads", "Hamstrings"], "Bodyweight"],
    ["Spin bike", "cardio", ["Quads"], "Machine/Cable"],
    ["Jump rope", "cardio", ["Calves"], "Other"],
    ["Hip thrust", "strength", ["Glutes"], "Barbell"],
    ["Leg press", "strength", ["Quads"], "Machine/Cable"],
    ["Cable curl", "strength", ["Biceps"], "Machine/Cable"],
    ["Hammer curls", "strength", ["Biceps"], "Dumbbell"],
    ["Lying leg curl", "strength", ["Hamstrings"], "Machine/Cable"],
    ["Walking lunges with dumbbells", "strength", ["Quads"], "Dumbbell"],
    ["Farmer's walk", "strength", ["Forearms", "Traps"], "Dumbbell"],
    ["Incline Dumbbell Press", "strength", ["Chest"], "Dumbbell"],
    ["Push-ups", "strength", ["Chest"], "Bodyweight"],
    ["Chin-ups", "strength", ["Lats"], "Bodyweight"],
    ["Seated cable row", "strength", ["Back", "Lats"], "Machine/Cable"],
    ["Lat pull-down", "strength", ["Lats"], "Machine/Cable"],
    ["Lever hip abduction", "strength", ["Hips/Adductors/Abductors"], "Machine/Cable"],
    ["Banded face pull", "strength", ["Shoulders"], "Bands"],
    ["Kettlebell plank pass", "strength", ["Abs/Core"], "Kettlebell"],
    ["Triceps pushdown", "strength", ["Triceps"], "Machine/Cable"],
    ["Nordic walking", "cardio", ["Quads"], "Other"],
    ["Nordic curl", "strength", ["Hamstrings"], "Machine/Cable"],
    ["Running lunges", "strength", ["Quads"], "Machine/Cable"],
    ["Plank walk", "strength", ["Abs/Core"], "Bodyweight"],
    ["Bike crunch", "strength", ["Abs/Core"], "Bodyweight"],
    ["Lateral band walk", "strength", ["Hips/Adductors/Abductors", "Glutes"], "Bands"],
    ["Crab walk", "strength", ["Triceps", "Glutes"], "Bodyweight"],
    ["Incline curl", "strength", ["Biceps"], "Dumbbell"],
    ["Incline treadmill walk", "cardio", ["Quads", "Hamstrings"], "Machine/Cable"],
    ["Decline sit-up", "strength", ["Abs/Core"], "Bodyweight"],
    ["Decline barbell press", "strength", ["Chest"], "Barbell"],
    ["Wrist curl", "strength", ["Forearms"], "Dumbbell"],
    ["Reverse pec deck", "strength", ["Shoulders"], "Dumbbell"],
    ["Reverse flyes", "strength", ["Shoulders"], "Dumbbell"],
    ["Cable glute kickback", "strength", ["Glutes"], "Machine/Cable"],
    ["Hike", "cardio", ["Quads"], "Bodyweight"],
    ["Close grip bench press", "strength", ["Triceps"], "Barbell"],
    ["Wide grip pulldown", "strength", ["Lats"], "Machine/Cable"],
    ["Reverse grip row", "strength", ["Back", "Lats"], "Machine/Cable"],
    ["Neutral grip pull up", "strength", ["Lats"], "Bodyweight"],
    ["Skull crushers", "strength", ["Triceps"], "Machine/Cable"],
    ["Dumbbell flys", "strength", ["Chest"], "Dumbbell"],
    ["Dead bugs", "strength", ["Abs/Core"], "Bodyweight"],
    ["Mountain climbers", "strength", ["Abs/Core"], "Bodyweight"],
    ["Cable pallof press", "strength", ["Abs/Core"], "Machine/Cable"],
    ["Landmine press", "strength", ["Shoulders"], "Barbell"],
    ["Hanging knee raises", "strength", ["Abs/Core"], "Bodyweight"],
    ["Wall sit", "strength", ["Quads"], "Bodyweight"],
    ["Bench dips", "strength", ["Triceps"], "Bodyweight"],
    ["Incline bench row", "strength", ["Back", "Lats"], "Machine/Cable"],
    ["Upright row", "strength", ["Shoulders", "Traps"], "Machine/Cable"],
    ["Neck curl", "strength", ["Neck"], "Other"],
    ["Behind the neck press", "strength", ["Shoulders"], "Dumbbell"],
    ["Pike push up", "strength", ["Shoulders"], "Bodyweight"],
    ["Handstand push-ups", "strength", ["Shoulders"], "Bodyweight"],
    ["Leg press calf raise", "strength", ["Calves"], "Machine/Cable"],
    ["Wide grip bench press", "strength", ["Chest"], "Barbell"],
    ["Diamond push-ups", "strength", ["Chest"], "Bodyweight"],
  ] as const)("%s", (name, category, primary, equipment) => {
    expect(guessFromRules(name)).toMatchObject({ category, primary, equipment });
  });

  it("knows nothing about a name with no keyword", () => {
    expect(guessFromRules("Zzz mystery move")).toBeNull();
    // "grip" is a modifier, never forearms on its own.
    expect(guessFromRules("Grip trainer")).toBeNull();
    expect(guessFromRules("")).toBeNull();
    // "run" inside another word is not running.
    expect(guessFromRules("Brunch")).toBeNull();
  });

  it("returns fresh lists each time", () => {
    guessFromRules("Cable curl")!.primary.push("Chest");
    expect(guessFromRules("Cable curl")!.primary).toEqual(["Biceps"]);
  });
});

describe("guessExercise", () => {
  it("tries the catalogue first, then the keyword rules", () => {
    // The rules alone would add Hamstrings as secondary; the catalogue entry wins.
    const machine = ex({ name: "Hip Thrust Machine", muscle_groups: ["Glutes"], equipment: "Machine/Cable" });
    expect(guessFromRules("hip thrust machine")?.secondary).toEqual(["Hamstrings"]);
    expect(guessExercise("hip thrust machine", [machine])?.secondary).toEqual([]);
    expect(guessExercise("cable curl", [machine])?.primary).toEqual(["Biceps"]);
  });

  it("is null when neither knows the name", () => {
    expect(guessExercise("Zzz mystery move", [thrust])).toBeNull();
  });
});
