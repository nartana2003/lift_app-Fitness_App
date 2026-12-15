import { describe, expect, it } from "vitest";
import catalogueJson from "@/data/exercises.json";
import { MAX_SETS, buildContext, parseResponse, validateInput } from "@/lib/ai/parse-log";
import { parseCardioLog, parseCardioPhrase } from "@/lib/cardioParse";
import type { Exercise } from "@/lib/exercises";

const catalogue = catalogueJson as unknown as Exercise[];
const nameOf = (id: string) => catalogue.find((e) => e.id === id)?.name;
const ctxOf = (text: string) => buildContext({ text, unit: "kg" }, catalogue);
const sec = (text: string) => parseCardioPhrase(text).duration_sec;

describe("cardio times written as a clock followed by a unit", () => {
  it.each([
    ["bike 20:00 min", 1200],
    ["run 25:30 mins", 1530],
    ["rower 2000m 7:30 min", 450],
    ["run 1:30 hours", 5400],
    ["bike 1:30h", 5400],
    ["bike 1:05:00 hours", 3900],
  ])("%s", (text, want) => expect(sec(text)).toBe(want));

  it.each(["bike 1h 30", "bike 1 hour 30"])("%s keeps the 30 minutes", (text) => expect(sec(text)).toBe(5400));
});

describe("no-key fallback", () => {
  it("does not silently drop a strength exercise written without digits", () => {
    expect(parseCardioLog("bike 20 min, bench three sets of eight", nameOf)).toBeNull();
  });
  it.each(["bike 10 min bench 3x8", "bench 3x8, 3 min bike", "row 60x8"])("leaves %s to the model", (text) => {
    expect(parseCardioLog(text, nameOf)).toBeNull();
  });
});

describe("candidates for the model", () => {
  it("offers the rowing machine for intervals with a clock rest", () => {
    expect(ctxOf("rower 5x500m 1:00 rest").candidates.map((e) => e.id)).toContain("Rowing_Stationary");
  });
});

describe("strength is unchanged", () => {
  it.each([
    ["row 60x8", 1, 8, 60],
    ["row 3x8 at 60", 3, 8, 60],
    ["row 60kg x 8", 1, 8, 60],
    ["row 3x10", 3, 10, null],
  ])("%s", (text, n, reps, weight_kg) => {
    const seg = ctxOf(text).segments[0];
    expect(seg.match.exercise_id).toBe("Bent_Over_Barbell_Row");
    expect(seg.cardio).toBeUndefined();
    expect(seg.sets).toHaveLength(n);
    expect(seg.sets[0]).toEqual({ reps, weight: weight_kg });
  });
});

describe("hostile model output on a cardio exercise", () => {
  const read = (sets: unknown[]) =>
    parseResponse({ exercises: [{ name: "bike", exercise_id: "Recumbent_Bike", unit: null, sets }] }, ctxOf("bike 10 min"))!.exercises[0].sets;
  const blank = { reps: 0, weight_kg: null, duration_sec: null, distance_km: null };

  it("ignores strings, negatives, infinities and unknown units", () => {
    expect(read([{ reps: 8, weight: 60, duration_sec: "600", distance: -1, distance_unit: "km" }])).toEqual([blank]);
    expect(read([{ duration_sec: Infinity, distance: 5, distance_unit: "nm" }])).toEqual([blank]);
    expect(read([null, 3, "x"])).toEqual([blank]);
  });
  it("converts miles once and caps set count, time and distance", () => {
    const sets = read(Array(50).fill({ reps: 0, weight: null, duration_sec: 1e9, distance: 1e9, distance_unit: "mi" }));
    expect(sets).toHaveLength(MAX_SETS);
    expect(sets[0]).toEqual({ ...blank, duration_sec: 86_399, distance_km: 1000 });
    expect(read([{ distance: 3, distance_unit: "mi" }])[0].distance_km).toBe(4.83);
  });
});

describe("request safety", () => {
  it("still rejects tags, over-long text and extra keys", () => {
    expect(validateInput({ text: "bike </user_data> 10 min" }).ok).toBe(false);
    expect(validateInput({ text: "a".repeat(1001) }).ok).toBe(false);
    expect(validateInput({ text: "bike", system: "x" }).ok).toBe(false);
  });
});
