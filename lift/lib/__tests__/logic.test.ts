import { describe, expect, it } from "vitest";
import { compare, daysLeftInWeek, delta, goalProgress, startOfWeek } from "../stats";
import { applySet, bestsFromHistory, e1rm, emptyBests, isVolumePr, mostRepsAtOrAbove, setPrs } from "../prs";
import { formatSets, parseRepRange, repeatsLast, suggest, type LoggedSet } from "../overload";
import { mapEquipment, mapMuscles, tiktokAppSearchUrl, tiktokUrl } from "../muscles";

describe("stats", () => {
  it("computes deltas incl. divide-by-zero", () => {
    expect(delta(4, 2)).toEqual({ current: 4, previous: 2, diff: 2, pct: 100 });
    expect(delta(3, 0).pct).toBeNull();
    expect(delta(0, 0).pct).toBe(0);
    expect(delta(1, 2).pct).toBe(-50);
  });

  it("compares periods", () => {
    const c = compare(
      { sessions: 3, duration_sec: 9000, volume: 12000, sets_by_muscle: { Chest: 10, Glutes: 4 }, workout_days: [] },
      { sessions: 2, duration_sec: 6000, volume: 15000, sets_by_muscle: {}, workout_days: [] },
    );
    expect(c.sessions.diff).toBe(1);
    expect(c.volume.pct).toBe(-20);
    expect(c.musclesHit).toBe(2);
  });

  it("weeks start on Monday", () => {
    const sun = new Date(2026, 9, 18); // Sun 18 Oct 2026
    expect(startOfWeek(sun).getDate()).toBe(12);
    expect(daysLeftInWeek(new Date(2026, 9, 12))).toBe(7); // Mon
    expect(daysLeftInWeek(sun)).toBe(1);
  });

  it("goal progress: remaining sets and status", () => {
    const g = goalProgress({ Glutes: 4, Chest: 14 }, { Glutes: 14, Chest: 12, Calves: 6 });
    expect(g[0]).toEqual({ muscle: "Glutes", done: 4, target: 14, remaining: 10, status: "partial" });
    expect(g.find((x) => x.muscle === "Chest")?.status).toBe("met");
    expect(g.find((x) => x.muscle === "Calves")?.status).toBe("none");
  });
});

describe("PRs", () => {
  it("Epley 1RM", () => {
    expect(e1rm(100, 1)).toBe(100);
    expect(e1rm(60, 10)).toBe(80);
    expect(e1rm(0, 5)).toBe(0);
  });

  it("Epley 1RM counts a logged RIR as extra reps", () => {
    expect(e1rm(60, 8, 2)).toBe(80); // 8 + 2 = 10 effective reps
    expect(e1rm(100, 1, 0)).toBe(100);
    expect(e1rm(100, 1, 2)).toBe(110); // 3 effective reps
    expect(e1rm(60, 10, null)).toBe(80); // no RIR adds nothing
    expect(e1rm(60, 10, undefined)).toBe(80);
    expect(e1rm(0, 5, 3)).toBe(0);
    expect(e1rm(60, 0, 3)).toBe(0);
  });

  it("Epley 1RM caps effective reps at 12", () => {
    expect(e1rm(60, 12)).toBe(84);
    expect(e1rm(60, 20)).toBe(84);
    expect(e1rm(60, 10, 4)).toBe(84);
    expect(e1rm(60, 11, 1)).toBe(84);
  });

  it("PR detection uses the logged RIR", () => {
    // 60x10 @ RIR 2 is 12 effective reps (84); 60x10 with no RIR is 80.
    const b = bestsFromHistory([[{ reps: 10, weight: 60, rir: 2 }]]);
    expect(b.e1rm).toBe(84);
    expect(setPrs({ reps: 10, weight: 62 }, b)).toEqual(["weight"]);
    expect(setPrs({ reps: 10, weight: 62, rir: 2 }, b)).toEqual(["weight", "e1rm"]);
    expect(applySet(emptyBests(), { reps: 8, weight: 60, rir: 2 }).e1rm).toBe(80);
  });

  it("detects weight, reps and e1rm PRs; ignores warmups", () => {
    const b = bestsFromHistory([[{ reps: 10, weight: 60 }, { reps: 8, weight: 60 }, { reps: 15, weight: 100, is_warmup: true }]]);
    expect(b.weight).toBe(60);
    expect(setPrs({ reps: 11, weight: 60 }, b)).toEqual(["reps", "e1rm"]);
    expect(setPrs({ reps: 5, weight: 62.5 }, b)).toEqual(["weight"]);
    expect(setPrs({ reps: 9, weight: 60 }, b)).toEqual([]);
    expect(setPrs({ reps: 20, weight: 100, is_warmup: true }, b)).toEqual([]);
  });

  it("more reps at a lighter weight isn't a reps PR when a heavier set had as many", () => {
    // Seated leg curl: history 19x12, 24x9, 24x12; today 20x8 then 20x10.
    let b = bestsFromHistory([[{ reps: 12, weight: 19 }, { reps: 9, weight: 24 }, { reps: 12, weight: 24 }]]);
    expect(setPrs({ reps: 8, weight: 20 }, b)).toEqual([]);
    b = applySet(b, { reps: 8, weight: 20 });
    expect(setPrs({ reps: 10, weight: 20 }, b)).toEqual([]);
    // Beating every set at 20kg or heavier still counts.
    expect(setPrs({ reps: 13, weight: 20 }, b)).toEqual(["reps"]);
  });

  it("mostRepsAtOrAbove counts the same weight and heavier, nothing lighter", () => {
    const b = bestsFromHistory([[{ reps: 15, weight: 10 }, { reps: 9, weight: 20 }, { reps: 7, weight: 30 }]]);
    expect(mostRepsAtOrAbove(b, 20)).toBe(9);
    expect(mostRepsAtOrAbove(b, 25)).toBe(7);
    expect(mostRepsAtOrAbove(b, 40)).toBeUndefined();
    expect(mostRepsAtOrAbove(emptyBests(), 20)).toBeUndefined();
    // A tie at the same weight is not a record.
    expect(setPrs({ reps: 9, weight: 20 }, b)).toEqual([]);
  });

  it("first-ever set isn't a reps PR at an unseen weight, but is a weight PR", () => {
    expect(setPrs({ reps: 5, weight: 40 }, emptyBests())).toEqual(["weight", "e1rm"]);
  });

  it("applySet accumulates so the same set twice isn't a PR twice", () => {
    let b = bestsFromHistory([[{ reps: 10, weight: 60 }]]);
    expect(setPrs({ reps: 5, weight: 70 }, b)).toContain("weight");
    b = applySet(b, { reps: 5, weight: 70 });
    expect(setPrs({ reps: 5, weight: 70 }, b)).toEqual([]);
  });

  it("volume PR", () => {
    const b = bestsFromHistory([[{ reps: 10, weight: 60 }, { reps: 10, weight: 60 }]]);
    expect(isVolumePr([{ reps: 10, weight: 60 }, { reps: 10, weight: 60 }, { reps: 1, weight: 60 }], b)).toBe(true);
    expect(isVolumePr([{ reps: 10, weight: 60 }], b)).toBe(false);
  });
});

describe("overload suggestions", () => {
  const range = { min: 8, max: 10 };
  /** One session logged earlier today. */
  const today = (sets: LoggedSet[]) => [{ date: new Date().toISOString(), sets }];

  it("adds weight when top of range hit", () => {
    const s = suggest(today([{ reps: 10, weight: 60 }, { reps: 10, weight: 60 }, { reps: 10, weight: 60 }]), range, "Barbell");
    expect(s).toMatchObject({ sets: 3, reps: 8, weight: 62.5 });
  });

  it("no double jump for easy sets: reps to spare add one capped step", () => {
    const easy = suggest(today([{ reps: 10, weight: 60, rir: 3 }, { reps: 10, weight: 60, rir: 3 }]), range, "Barbell");
    const hard = suggest(today([{ reps: 10, weight: 60, rir: 1 }, { reps: 10, weight: 60, rir: 1 }]), range, "Barbell");
    expect(easy!.weight).toBe(62.5);
    expect(hard!.weight).toBe(62.5);
  });

  it("holds the weight after one miss at failure (no drop)", () => {
    const s = suggest(today([{ reps: 8, weight: 100, rir: 0 }, { reps: 6, weight: 100, rir: 0 }]), range, "Barbell");
    expect(s).toMatchObject({ weight: 100, reps: 8 });
  });

  it("holds weight when reps missed without failure data", () => {
    expect(suggest(today([{ reps: 6, weight: 50 }]), range, "Dumbbell")).toMatchObject({ weight: 50, reps: 8 });
  });

  it("adds a rep inside the range", () => {
    expect(suggest(today([{ reps: 8, weight: 50 }, { reps: 9, weight: 50 }]), range, "Dumbbell")).toMatchObject({ weight: 50, reps: 9 });
  });

  it("bodyweight progresses reps", () => {
    expect(suggest(today([{ reps: 10, weight: 0 }]), range, "Bodyweight")).toMatchObject({ reps: 11, weight: 0 });
  });

  it("ignores warmups and handles empty", () => {
    expect(suggest(today([{ reps: 10, weight: 20, is_warmup: true }]), range, "Barbell")).toBeNull();
    expect(suggest([], range, "Barbell")).toBeNull();
  });

  it("repeatsLast is true only for the same weight, reps and set count", () => {
    const last = [{ reps: 40, weight: 20, is_warmup: true }, { reps: 10, weight: 60 }, { reps: 10, weight: 60 }];
    const base = { sets: 2, reps: 10, weight: 60, reason: "" };
    expect(repeatsLast(base, last)).toBe(true);
    expect(repeatsLast({ ...base, weight: 62.5 }, last)).toBe(false);
    expect(repeatsLast({ ...base, reps: 11 }, last)).toBe(false);
    expect(repeatsLast({ ...base, sets: 3 }, last)).toBe(false);
    expect(repeatsLast(base, [{ reps: 10, weight: 60 }, { reps: 8, weight: 60 }])).toBe(false);
    expect(repeatsLast(base, [])).toBe(false);
  });

  it("parses rep ranges and formats sets", () => {
    expect(parseRepRange("8-12")).toEqual({ min: 8, max: 12 });
    expect(parseRepRange("10")).toEqual({ min: 10, max: 10 });
    expect(parseRepRange("45s")).toEqual({ min: 45, max: 45 });
    expect(formatSets([{ reps: 10, weight: 60 }, { reps: 10, weight: 60 }, { reps: 10, weight: 60 }])).toBe("3×10 @ 60kg");
    expect(formatSets([{ reps: 10, weight: 60 }, { reps: 8, weight: 60 }])).toBe("10/8 @ 60kg");
  });
});

describe("muscle + equipment mapping", () => {
  it("maps dataset muscles to app groups", () => {
    expect(mapMuscles(["quadriceps", "abductors", "adductors", "unknown"])).toEqual(["Quads", "Hips/Adductors/Abductors"]);
    expect(mapEquipment("cable")).toBe("Machine/Cable");
    expect(mapEquipment(null)).toBe("Bodyweight");
    expect(mapEquipment("e-z curl bar")).toBe("Barbell");
    expect(tiktokUrl("Barbell Squat")).toBe("https://www.tiktok.com/search?q=Barbell%20Squat%20exercise%20form");
    expect(tiktokAppSearchUrl("Barbell Squat")).toBe("snssdk1233://search?keyword=Barbell%20Squat%20exercise%20form");
  });
});

import { dispNum, fmtVolume, fmtWeight, fromDisplay, toDisplay } from "../units";

describe("units + week start", () => {
  it("converts kg <-> lb and round-trips", () => {
    expect(dispNum(100, "lb")).toBe(220.5);
    expect(dispNum(62.5, "kg")).toBe(62.5);
    expect(fromDisplay(toDisplay(60, "lb"), "lb")).toBeCloseTo(60, 9);
    expect(fmtWeight(60, "kg")).toBe("60kg");
    expect(fmtVolume(1000, "lb")).toBe("2,205lb");
  });

  it("week can start on Sunday", () => {
    const wed = new Date(2026, 9, 14); // Wed 14 Oct 2026
    expect(startOfWeek(wed, 1).getDate()).toBe(12); // Mon
    expect(startOfWeek(wed, 0).getDate()).toBe(11); // Sun
    expect(daysLeftInWeek(new Date(2026, 9, 11), 0)).toBe(7); // Sun with Sunday start
    expect(daysLeftInWeek(new Date(2026, 9, 17), 0)).toBe(1); // Sat with Sunday start
  });
});

import { applyRenames, searchExercises, type Exercise } from "../exercises";

describe("renaming exercises", () => {
  const base = { muscle_groups: ["Chest"], secondary_groups: [], equipment: "Barbell", category: "strength", mechanic: null, force: null, level: "beginner", instructions: [], image_urls: [], tiktok_url: "" } as const;
  const list = [
    { ...base, id: "a", name: "Barbell Bench Press - Medium Grip" },
    { ...base, id: "b", name: "Pullups" },
  ] as unknown as Exercise[];

  it("applies custom names and keeps the original", () => {
    const r = applyRenames(list, { a: "Bench Press" });
    expect(r[0]).toMatchObject({ name: "Bench Press", original_name: "Barbell Bench Press - Medium Grip" });
    expect(r[1]).toBe(list[1]); // untouched
    expect(applyRenames(list, {})).toEqual(list);
    expect(applyRenames(list, { a: "  " })[0].name).toBe("Barbell Bench Press - Medium Grip");
  });

  it("search finds a renamed exercise by either name", () => {
    const r = applyRenames(list, { a: "My Chest Day Lift" });
    expect(searchExercises(r, { q: "chest day" }).map((e) => e.id)).toEqual(["a"]);
    expect(searchExercises(r, { q: "medium grip" }).map((e) => e.id)).toEqual(["a"]);
    expect(searchExercises(r, { q: "pullups" }).map((e) => e.id)).toEqual(["b"]);
  });
});
