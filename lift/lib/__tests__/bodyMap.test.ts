import { describe, expect, it } from "vitest";
import { MUSCLE_GROUPS } from "../muscles";
import { bodyMapData, GROUP_MAP, intensityLevel, monthSetsPerWeek } from "../bodyMap";

describe("body map", () => {
  it("every muscle group is mapped", () => {
    for (const g of MUSCLE_GROUPS) expect(GROUP_MAP[g].muscles.length).toBeGreaterThan(0);
  });

  it("shade levels by sets", () => {
    expect([0, 1, 3.9, 4, 9.9, 10, 14.9, 15, 30].map((n) => intensityLevel(n))).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("only returns muscles for the requested side, repeated by shade level", () => {
    const sets = { Chest: 9, Glutes: 5, Quads: 0 };
    const front = bodyMapData(sets, "anterior");
    expect(front).toHaveLength(2); // chest at level 2
    expect(front.every((d) => d.muscles.includes("chest"))).toBe(true);
    const back = bodyMapData(sets, "posterior");
    expect(back).toHaveLength(2); // glutes at level 2
    expect(back[0].muscles).toEqual(["gluteal"]);
  });

  it("scales a past month by its full length (28, 30, 31 days)", () => {
    const at = (m: number) => monthSetsPerWeek({ Chest: 28 }, new Date(2025, m, 1), new Date(2026, 5, 15)).Chest;
    expect(at(1)).toBeCloseTo(7); // Feb 2025, 28 days
    expect(at(3)).toBeCloseTo(28 / (30 / 7)); // Apr, 30 days
    expect(at(0)).toBeCloseTo(28 / (31 / 7)); // Jan, 31 days
  });

  it("scales the current month by days elapsed including today", () => {
    const r = monthSetsPerWeek({ Chest: 10 }, new Date(2026, 5, 1), new Date(2026, 5, 10));
    expect(r.Chest).toBeCloseTo(7);
    expect(intensityLevel(r.Chest)).toBe(2);
  });

  it("month cut-offs for a 30 day month land near 17, 43 and 64 sets", () => {
    const lvl = (n: number) => intensityLevel(monthSetsPerWeek({ A: n }, new Date(2025, 3, 1), new Date(2026, 5, 15)).A);
    expect([0, 16, 18, 42, 43, 63, 65].map(lvl)).toEqual([0, 1, 2, 2, 3, 3, 4]);
  });

  it("with a target, shade is the share done: thirds, and black at 100% or more", () => {
    expect([0, 1, 3, 4, 7, 8, 11, 12, 30].map((n) => intensityLevel(n, 12))).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
    expect(intensityLevel(5, 5)).toBe(4);
    expect(intensityLevel(5, 20)).toBe(1);
  });

  it("a missing or zero target falls back to the fixed steps", () => {
    for (const t of [undefined, 0]) {
      expect([0, 3.9, 4, 10, 15].map((n) => intensityLevel(n, t))).toEqual([0, 1, 2, 3, 4]);
    }
  });

  it("bodyMapData uses each group's own target and the fixed steps for groups without one", () => {
    const data = bodyMapData({ Chest: 6, Quads: 6 }, "anterior", { Chest: 6 });
    expect(data.filter((d) => d.muscles.includes("chest"))).toHaveLength(4); // 100% of target
    expect(data.filter((d) => d.muscles.includes("quadriceps"))).toHaveLength(2); // 6 sets, no target
  });

  it("groups sharing a muscle take the highest level and never pass 4", () => {
    const data = bodyMapData({ Back: 20, Lats: 20 }, "posterior");
    expect(data).toHaveLength(4);
    const mixed = bodyMapData({ Back: 20, Lats: 5 }, "posterior");
    expect(mixed).toHaveLength(4);
    expect(bodyMapData({ Back: 2, Lats: 5 }, "posterior")).toHaveLength(2);
  });
});
