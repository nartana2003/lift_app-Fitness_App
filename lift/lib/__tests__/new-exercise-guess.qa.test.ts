// QA: names a user is likely to type for an exercise the catalogue lacks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guessExercise } from "../exerciseGuess";
import type { Exercise } from "../exercises";

const catalogue = JSON.parse(readFileSync(join(__dirname, "../../public/exercises.json"), "utf8")) as Exercise[];
const guess = (name: string) => guessExercise(name, catalogue);

describe("strength names are never filled in as cardio", () => {
  it.each(["Plank walk", "Crab walk", "Lateral band walk", "Bike crunch", "Running lunges"])("%s", (name) => {
    expect(guess(name)?.category).not.toBe("cardio");
  });
});

describe("a modifier word does not override the exercise", () => {
  it.each([
    ["Incline curl", "Biceps"],
    ["Incline row", "Back"],
    ["Incline lateral raise", "Shoulders"],
    ["Decline sit up", "Abs/Core"],
    ["Wrist curl", "Forearms"],
    ["Rear delt fly", "Shoulders"],
    ["Reverse fly", "Shoulders"],
    ["Cable glute kickback", "Glutes"],
  ])("%s trains %s", (name, muscle) => {
    const g = guess(name);
    // No guess at all is acceptable; a wrong one is not.
    if (g) expect(g.primary).toContain(muscle);
  });
});

describe("hostile names", () => {
  it.each(["", "   ", "!!!", "x".repeat(5000), "<script>alert(1)</script>", "__proto__", "constructor"])("does not throw on %j", (name) => {
    expect(() => guess(name)).not.toThrow();
  });
});
