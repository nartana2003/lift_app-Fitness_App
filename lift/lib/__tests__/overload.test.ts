import { describe, expect, it } from "vitest";
import { increment, repeatsLast, suggest, type LoggedSet } from "../overload";

const range = { min: 8, max: 12 };
/** `n` working sets of reps x weight, RIR on each when given. */
const sets = (n: number, reps: number, weight: number, rir: number | null = null): LoggedSet[] =>
  Array.from({ length: n }, () => ({ reps, weight, rir }));
const UPPER = ["Chest"];
const LOWER = ["Quads"];

describe("increment", () => {
  it("steps by equipment: dumbbells go up 1 kg", () => {
    expect(increment("Barbell")).toBe(2.5);
    expect(increment("Machine/Cable")).toBe(2.5);
    expect(increment("Dumbbell")).toBe(1);
    expect(increment("Kettlebell")).toBe(2);
    expect(increment("Bodyweight")).toBe(0);
    expect(increment("Bands")).toBe(0);
  });
});

describe("suggest with RIR logged", () => {
  it("80x10 @ RIR 2 -> same weight, 11 reps", () => {
    expect(suggest([sets(3, 10, 80, 2)], range, "Barbell", UPPER)).toMatchObject({ sets: 3, weight: 80, reps: 11 });
  });

  it("80x10 @ RIR 4 -> one 2.5% step up to 82.5, reps back to 8", () => {
    const s = suggest([sets(3, 10, 80, 4)], range, "Barbell", UPPER)!;
    expect(s).toMatchObject({ sets: 3, weight: 82.5, reps: 8 });
    expect(s.reason).toBe("Reps to spare at 80. Go up to 82.5.");
  });

  it("inside the range, extra reps to spare raise the rep target, capped at the top", () => {
    expect(suggest([sets(3, 9, 80, 3)], range, "Barbell", UPPER)!.reps).toBe(11); // 9 + 1 + 1
    expect(suggest([sets(3, 10, 80, 0)], range, "Barbell", UPPER)!.reps).toBe(11);
    expect(suggest([sets(3, 11, 80, 2)], range, "Barbell", UPPER)!.reps).toBe(12);
  });

  it("uses the first top set's RIR and the fewest reps at the top weight", () => {
    const last = [{ reps: 10, weight: 80, rir: 3 }, { reps: 9, weight: 80, rir: 1 }, { reps: 12, weight: 60, rir: null }];
    expect(suggest([last], range, "Barbell", UPPER)).toMatchObject({ sets: 2, weight: 80, reps: 11 }); // 9 + 1 + (3 - 2)
  });

  it("the predicted-reps rule keeps the jump to the heaviest step that still allows range.min + 2", () => {
    // 100x8 @ RIR 6 on a 4-6 range: e1RM 140 still predicts 6 reps at 115; the lower-body 5% cap (105) wins.
    expect(suggest([sets(3, 8, 100, 6)], { min: 4, max: 6 }, "Barbell", LOWER)!.weight).toBe(105);
    // 200x10 @ RIR 4 on a 10-12 range: e1RM 280 predicts 12 reps only at 200, so the jump is held to one step (not 5%).
    expect(suggest([sets(3, 10, 200, 4)], { min: 10, max: 12 }, "Barbell", LOWER)!.weight).toBe(202.5);
  });

  it("hitting the top of the range with little to spare still adds weight", () => {
    expect(suggest([sets(3, 12, 80, 1)], range, "Barbell", UPPER)).toMatchObject({ weight: 82.5, reps: 8 });
  });
});

describe("suggest without RIR (double progression)", () => {
  it("3x12 @ 100 -> weight up, reps to the bottom", () => {
    const s = suggest([sets(3, 12, 100)], range, "Barbell", UPPER)!;
    expect(s).toMatchObject({ sets: 3, weight: 102.5, reps: 8 });
    expect(s.reason).toBe("Hit 12 on every set. Go up to 102.5.");
  });

  it("3x10 @ 100 -> same weight, 11 reps", () => {
    expect(suggest([sets(3, 10, 100)], range, "Barbell", UPPER)).toMatchObject({ weight: 100, reps: 11 });
  });

  it("only the most recent session decides", () => {
    expect(suggest([sets(3, 8, 90), sets(3, 12, 100)], range, "Barbell", UPPER)!.weight).toBe(102.5);
    expect(suggest([sets(3, 12, 100), sets(3, 9, 102.5)], range, "Barbell", UPPER)).toMatchObject({ weight: 102.5, reps: 10 });
  });
});

describe("weight step", () => {
  it("lower body uses a 5% step, upper body 2.5%", () => {
    expect(suggest([sets(3, 12, 100)], range, "Barbell", LOWER)!.weight).toBe(105);
    expect(suggest([sets(3, 12, 140)], range, "Barbell", ["Hamstrings", "Glutes"])!.weight).toBe(147.5); // 7 rounds to 7.5
    expect(suggest([sets(3, 12, 140)], range, "Barbell", ["Lower back"])!.weight).toBe(147.5);
    expect(suggest([sets(3, 12, 200)], range, "Barbell", UPPER)!.weight).toBe(205);
  });

  it("unknown muscles count as upper body", () => {
    expect(suggest([sets(3, 12, 200)], range, "Barbell")!.weight).toBe(205);
    expect(suggest([sets(3, 12, 200)], range, "Barbell", [])!.weight).toBe(205);
  });

  it("small weights never step below the equipment minimum", () => {
    expect(suggest([sets(3, 12, 20)], range, "Barbell", UPPER)!.weight).toBe(22.5);
    expect(suggest([sets(3, 12, 20)], range, "Barbell", LOWER)!.weight).toBe(22.5);
    expect(suggest([sets(3, 12, 30)], range, "Machine/Cable", LOWER)!.weight).toBe(32.5);
    expect(suggest([sets(3, 12, 12)], range, "Kettlebell", UPPER)!.weight).toBe(14);
  });

  it("dumbbell 10 kg, all sets 12 -> 11 kg x 8", () => {
    expect(suggest([sets(3, 12, 10)], range, "Dumbbell", UPPER)).toMatchObject({ sets: 3, weight: 11, reps: 8 });
  });

  it("rounds the percentage step to the plate step", () => {
    expect(suggest([sets(3, 12, 60)], range, "Dumbbell", LOWER)!.weight).toBe(63);
    expect(suggest([sets(3, 12, 50)], range, "Dumbbell", UPPER)!.weight).toBe(51);
  });
});

describe("missed reps", () => {
  it("80x7 @ RIR 0 once -> hold 80, aim for 8", () => {
    const s = suggest([sets(3, 7, 80, 0)], range, "Barbell", UPPER)!;
    expect(s).toMatchObject({ weight: 80, reps: 8 });
    expect(s.reason).toBe("Stay at 80 and aim for 8+ reps on every set.");
  });

  it("two misses in a row -> drop about 5%, rounded to the plate step", () => {
    const s = suggest([sets(3, 7, 80, 0), sets(3, 7, 80, 0)], range, "Barbell", UPPER)!;
    expect(s).toMatchObject({ weight: 75, reps: 8 });
    expect(s.reason).toBe("Missed 8 reps twice in a row. Drop to 75 and rebuild.");
    // Without RIR too.
    expect(suggest([sets(3, 6, 100), sets(3, 7, 100)], range, "Barbell", UPPER)!.weight).toBe(95);
  });

  it("the earlier miss must be at the same weight, so a new weight after a drop gets its own first try", () => {
    // 85 missed, then 80 missed: hold 80 (no second drop straight away).
    expect(suggest([sets(3, 7, 85), sets(3, 7, 80)], range, "Barbell", UPPER)!.weight).toBe(80);
    expect(suggest([sets(3, 7, 85), sets(3, 7, 85)], range, "Barbell", UPPER)!.weight).toBe(80);
    expect(suggest([sets(3, 7, 75), sets(3, 7, 80)], range, "Barbell", UPPER)!.weight).toBe(80);
    expect(suggest([sets(3, 9, 80), sets(3, 7, 80)], range, "Barbell", UPPER)!.weight).toBe(80);
    expect(suggest([sets(3, 7, 80, 0), sets(3, 9, 80), sets(3, 7, 80)], range, "Barbell", UPPER)!.weight).toBe(80);
  });

  it("the drop is always at least one step and never to zero", () => {
    expect(suggest([sets(3, 6, 10), sets(3, 6, 10)], range, "Dumbbell", UPPER)!.weight).toBe(9);
    expect(suggest([sets(3, 6, 2.5), sets(3, 6, 2.5)], range, "Barbell", UPPER)!.weight).toBe(2.5);
  });

  it("bodyweight holds the reps target after misses", () => {
    expect(suggest([sets(3, 6, 0), sets(3, 6, 0)], range, "Bodyweight", UPPER)).toMatchObject({ weight: 0, reps: 8 });
  });
});

describe("bodyweight and bands", () => {
  it("at or past the top of the range always targets last time's fewest reps + 1", () => {
    const at = suggest([sets(3, 12, 0)], range, "Bodyweight", UPPER)!;
    expect(at).toMatchObject({ weight: 0, reps: 13 });
    const past = sets(3, 13, 0);
    const s = suggest([past], range, "Bodyweight", UPPER)!;
    expect(s).toMatchObject({ sets: 3, weight: 0, reps: 14 });
    expect(repeatsLast(s, past)).toBe(false);
    expect(suggest([[{ reps: 15, weight: 0 }, { reps: 13, weight: 0 }]], range, "Bands", UPPER)!.reps).toBe(14);
  });

  it("reps to spare never add weight", () => {
    expect(suggest([sets(3, 10, 0, 5)], range, "Bodyweight", UPPER)).toMatchObject({ weight: 0, reps: 12 });
    expect(suggest([sets(3, 12, 0, 5)], range, "Bodyweight", UPPER)).toMatchObject({ weight: 0, reps: 13 });
  });
});
