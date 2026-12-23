import { describe, expect, it } from "vitest";
import { isPrimary, primaryMuscles } from "../muscleRoles";

const get = (id: string) => ({ bench: { muscle_groups: ["Chest"] }, row: { muscle_groups: ["Back", "Lats"] } })[id as "bench" | "row"];

describe("primaryMuscles", () => {
  it("is the primary muscles of the exercises in the routines", () => {
    const roles = primaryMuscles([{ exercises: [{ exercise_id: "bench" }] }, { exercises: [{ exercise_id: "row" }, { exercise_id: "bench" }] }], get);
    expect([...roles!].sort()).toEqual(["Back", "Chest", "Lats"]);
  });

  it("is null with no routines or only unknown exercises, so nothing is split yet", () => {
    expect(primaryMuscles([], get)).toBeNull();
    expect(primaryMuscles([{ exercises: [{ exercise_id: "gone" }] }], get)).toBeNull();
  });
});

describe("isPrimary", () => {
  it("is false for muscles outside the set and true for all when there is no split", () => {
    const roles = new Set(["Chest"]);
    expect(isPrimary(roles, "Chest")).toBe(true);
    expect(isPrimary(roles, "Triceps")).toBe(false);
    expect(isPrimary(null, "Triceps")).toBe(true);
  });
});
