import { describe, expect, it } from "vitest";
import { MUSCLE_GROUPS } from "../muscles";
import { bodyMapData, GROUP_MAP, intensityLevel, weeksInMonth } from "../bodyMap";

describe("body map", () => {
  it("every muscle group is mapped", () => {
    for (const g of MUSCLE_GROUPS) expect(GROUP_MAP[g].muscles.length).toBeGreaterThan(0);
  });

  it("shade levels by sets", () => {
    expect([0, 1, 3.9, 4, 9.5, 10, 14.5, 15, 30].map(intensityLevel)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("only returns muscles for the requested side, repeated by shade level", () => {
    const sets = { Chest: 12, Glutes: 5, Quads: 0 };
    const front = bodyMapData(sets, "anterior");
    expect(front).toHaveLength(3); // chest at level 3
    expect(front.every((d) => d.muscles.includes("chest"))).toBe(true);
    const back = bodyMapData(sets, "posterior");
    expect(back).toHaveLength(2); // glutes at level 2
    expect(back[0].muscles).toEqual(["gluteal"]);
  });

  it("scales a month to weeks: full length for past months, days elapsed for the current one", () => {
    const past = new Date(2025, 0, 1);
    const later = new Date(2026, 5, 20);
    expect(weeksInMonth(new Date(2026, 1, 1), later)).toBe(4); // 28 days
    expect(weeksInMonth(new Date(2026, 3, 1), later)).toBeCloseTo(30 / 7);
    expect(weeksInMonth(new Date(2026, 0, 1), later)).toBeCloseTo(31 / 7);
    expect(weeksInMonth(past, later)).toBeCloseTo(31 / 7);
    expect(weeksInMonth(new Date(2026, 5, 1), new Date(2026, 5, 10))).toBeCloseTo(10 / 7);
    expect(intensityLevel(40 / weeksInMonth(new Date(2026, 3, 1), later))).toBe(2);
  });
});
