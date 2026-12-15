import { describe, expect, it } from "vitest";
import { guessFromRules } from "../exerciseGuess";

// Names the rules guess confidently wrong (a wrong guess is worse than none). Expected: the right muscle, or no guess.
const WRONG: [string, string][] = [
  ["Bench dips", "Triceps"], ["Incline bench row", "Back"], ["Upright row", "Shoulders"],
  ["Neck curl", "Neck"], ["Behind the neck press", "Shoulders"], ["Pike push up", "Shoulders"], ["Handstand push up", "Shoulders"],
];
describe("confidently wrong guesses", () => {
  for (const [name, right] of WRONG) {
    it(name, () => {
      const g = guessFromRules(name);
      if (g) expect(g.primary, JSON.stringify(g)).toContain(right);
    });
  }
});
describe("grip names stay fixed", () => {
  it.each(["Grip strength", "Hand gripper", "Grip trainer"])("%s is not forearms by accident", (n) => expect(guessFromRules(n)).toBeNull());
  it.each([["Wide grip bench press", "Chest"], ["Close grip lat pulldown", "Lats"], ["Hammer grip curl", "Biceps"], ["Close-grip bench press", "Triceps"]])("%s", (n, m) =>
    expect(guessFromRules(n)?.primary[0]).toBe(m));
});
