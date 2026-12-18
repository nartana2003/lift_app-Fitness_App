import { describe, expect, it } from "vitest";
import { increment, repeatsLast, suggest, type LoggedSession, type LoggedSet } from "../overload";

const range = { min: 8, max: 12 };
const NOW = new Date("2026-12-16T12:00:00.000Z");
const DAY = 864e5;
/** `n` working sets of reps x weight, RIR on each when given. */
const sets = (n: number, reps: number, weight: number, rir: number | null = null): LoggedSet[] =>
  Array.from({ length: n }, () => ({ reps, weight, rir }));
/** One session `daysAgo` days before NOW. */
const at = (daysAgo: number, s: LoggedSet[]): LoggedSession => ({ date: new Date(NOW.getTime() - daysAgo * DAY).toISOString(), sets: s });
/** Sessions 3 days apart, most recent last (3 days ago). */
const hist = (...list: LoggedSet[][]): LoggedSession[] => list.map((s, i) => at(3 * (list.length - i), s));
const UPPER = ["Chest"];
const LOWER = ["Quads"];
type Eq = Parameters<typeof suggest>[2];
const run = (sessions: LoggedSession[], r = range, eq: Eq = "Barbell", muscles: readonly string[] = UPPER) =>
  suggest(sessions, r, eq, muscles, NOW);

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

describe("suggest with RIR logged (weight from the e1RM)", () => {
  it("80x8 @ RIR 2 already fits range.min at RIR 2: same weight, 9 reps", () => {
    expect(run(hist(sets(3, 8, 80, 2)))).toMatchObject({ sets: 3, weight: 80, reps: 9 });
    expect(run(hist(sets(3, 9, 80, 2)))).toMatchObject({ weight: 80, reps: 10 });
  });

  it("80x10 @ RIR 2 predicts 8 reps at RIR 2 at 84: one step up to 82.5, reps back to 8", () => {
    const s = run(hist(sets(3, 10, 80, 2)))!;
    expect(s).toMatchObject({ sets: 3, weight: 82.5, reps: 8 });
    expect(s.reason).toBe("Reps to spare at 80. Go up to 82.5.");
  });

  it("80x10 @ RIR 4 -> one 2.5% step up to 82.5, reps back to 8", () => {
    const s = run(hist(sets(3, 10, 80, 4)))!;
    expect(s).toMatchObject({ sets: 3, weight: 82.5, reps: 8 });
    expect(s.reason).toBe("Reps to spare at 80. Go up to 82.5.");
  });

  it("inside the range, reps to spare above RIR 2 raise the rep target, capped at the top", () => {
    expect(run(hist(sets(3, 8, 80, 3)))!).toMatchObject({ weight: 80, reps: 10 }); // 8 + 1 + 1
    expect(run(hist(sets(3, 9, 80, 1)))!).toMatchObject({ weight: 80, reps: 10 });
    expect(run(hist(sets(3, 10, 80, 0)))!).toMatchObject({ weight: 80, reps: 11 });
    expect(run(hist(sets(3, 11, 0, 4)), range, "Bodyweight")!.reps).toBe(12); // 11 + 1 + 2, capped at 12
  });

  it("the jump is the heaviest step that still allows range.min + 2, capped at the usual step", () => {
    // 100x8 @ RIR 6 on a 4-6 range: e1RM 140 still predicts 6 reps at 115; the lower-body 5% cap (105) wins.
    expect(run(hist(sets(3, 8, 100, 6)), { min: 4, max: 6 }, "Barbell", LOWER)!.weight).toBe(105);
    // Upper body: the same estimate is capped at 2.5% (one step).
    expect(run(hist(sets(3, 8, 80, 6)), { min: 4, max: 6 })!.weight).toBe(82.5);
    // 200x10 @ RIR 4 on a 10-12 range: e1RM 280 predicts 12 reps only at 200, so the jump is held to one step (not 5%).
    expect(run(hist(sets(3, 10, 200, 4)), { min: 10, max: 12 }, "Barbell", LOWER)!.weight).toBe(202.5);
    // Dumbbells: 20x10 @ RIR 4 (e1RM 28) fits 8 reps at RIR 2 at 21, the 1 kg step.
    expect(run(hist(sets(3, 10, 20, 4)), range, "Dumbbell", LOWER)!.weight).toBe(21);
  });

  it("hitting the top of the range with little to spare still adds weight", () => {
    const s = run(hist(sets(3, 12, 80, 1)))!;
    expect(s).toMatchObject({ weight: 82.5, reps: 8 });
    expect(s.reason).toBe("Hit 12 on every set. Go up to 82.5.");
  });

  it("near failure at the bottom of the range eases off, one step at most", () => {
    // 80x8 @ RIR 0: e1RM 101.3 predicts 8 reps at RIR 2 only at 76, so 77.5 (not 75).
    const s = run(hist(sets(3, 8, 80, 0)))!;
    expect(s).toMatchObject({ sets: 3, weight: 77.5, reps: 8 });
    expect(s.reason).toBe("Little left in the tank at 80. Ease to 77.5.");
    expect(run(hist(sets(3, 9, 20, 0)), range, "Dumbbell")).toMatchObject({ weight: 19, reps: 8 });
  });

  it("never eases a weight down to zero", () => {
    expect(run(hist(sets(3, 8, 2.5, 0)))).toMatchObject({ weight: 2.5, reps: 9 });
  });

  it("uses the most recent session's e1RM, not an older better one", () => {
    // The older 80x12 @ RIR 3 is ignored for the weight; the latest 80x8 @ RIR 2 holds 80.
    expect(run(hist(sets(3, 12, 80, 3), sets(3, 8, 80, 2)))).toMatchObject({ weight: 80, reps: 9 });
  });

  it("lighter back-off sets count toward the e1RM and the set count", () => {
    const top = sets(2, 4, 100, 2); // e1RM 120 fits exactly 100 for 4 reps at RIR 2 on a 4-6 range
    expect(run(hist(top), { min: 4, max: 6 })).toMatchObject({ sets: 2, weight: 100, reps: 5 });
    const withBackOff = [...top, { reps: 9, weight: 90, rir: 2 }]; // e1RM 123 fits 102.5
    expect(run(hist(withBackOff), { min: 4, max: 6 })).toMatchObject({ sets: 3, weight: 102.5, reps: 4 });
  });

  it("the typical top set decides, and the best set sets the e1RM", () => {
    const last = [{ reps: 10, weight: 80, rir: 3 }, { reps: 9, weight: 80, rir: 1 }, { reps: 12, weight: 60, rir: null }];
    // Typical top set 9 reps; the best set 80x10 @ RIR 3 (e1RM 112) fits 82.5, one upper-body step.
    expect(run(hist(last))).toMatchObject({ sets: 3, weight: 82.5, reps: 8 });
  });

  it("mixed RIR: the rated top sets count, unrated ones are not read as failure", () => {
    const mixed = [{ reps: 10, weight: 80 }, { reps: 10, weight: 80 }, { reps: 10, weight: 80, rir: 4 }];
    expect(run(hist(mixed))).toMatchObject({ weight: 82.5, reps: 8 });
    // RIR on a back-off set only: the top sets have none, so double progression (no false ease-off at 80x8).
    const backOffOnly = [{ reps: 8, weight: 80 }, { reps: 8, weight: 80 }, { reps: 10, weight: 70, rir: 4 }];
    expect(run(hist(backOffOnly))).toMatchObject({ weight: 80, reps: 9 });
  });
});

describe("suggest without RIR (double progression)", () => {
  it("3x12 @ 100 -> weight up, reps to the bottom", () => {
    const s = run(hist(sets(3, 12, 100)))!;
    expect(s).toMatchObject({ sets: 3, weight: 102.5, reps: 8 });
    expect(s.reason).toBe("Hit 12 on every set. Go up to 102.5.");
  });

  it("3x10 @ 100 -> same weight, 11 reps", () => {
    const s = run(hist(sets(3, 10, 100)))!;
    expect(s).toMatchObject({ weight: 100, reps: 11 });
    expect(s.reason).toBe("Same weight, add a rep to every set (target 11).");
  });

  it("the typical top set decides: one weak last set does not hold back an increase", () => {
    const s = run(hist([...sets(2, 12, 100), { reps: 10, weight: 100 }]))!;
    expect(s).toMatchObject({ weight: 102.5, reps: 8 });
    expect(s.reason).toBe("Hit 12 on most sets. Go up to 102.5.");
    // But one strong set does not carry the session: 12/10/10 stays.
    expect(run(hist([{ reps: 12, weight: 100 }, ...sets(2, 10, 100)]))).toMatchObject({ weight: 100, reps: 11 });
    // 4 sets: the lower median (12, 12, 11, 10 -> 11).
    expect(run(hist([{ reps: 12, weight: 100 }, { reps: 12, weight: 100 }, { reps: 11, weight: 100 }, { reps: 10, weight: 100 }]))).toMatchObject({ weight: 100, reps: 12 });
  });

  it("back-off sets count toward the set count but not the top-weight judgement", () => {
    expect(run(hist([...sets(2, 10, 100), { reps: 6, weight: 80 }]))).toMatchObject({ sets: 3, weight: 100, reps: 11 });
  });

  it("the most recent session decides progress", () => {
    expect(run(hist(sets(3, 8, 90), sets(3, 12, 100)))!.weight).toBe(102.5);
    expect(run(hist(sets(3, 12, 100), sets(3, 9, 102.5)))).toMatchObject({ weight: 102.5, reps: 10 });
  });

  it("takes the default `now` when none is given", () => {
    const today = [{ date: new Date().toISOString(), sets: sets(3, 10, 100) }];
    expect(suggest(today, range, "Barbell")).toMatchObject({ weight: 100, reps: 11 });
  });
});

describe("weight step", () => {
  it("lower body uses a 5% step, upper body 2.5%", () => {
    expect(run(hist(sets(3, 12, 100)), range, "Barbell", LOWER)!.weight).toBe(105);
    expect(run(hist(sets(3, 12, 140)), range, "Barbell", ["Hamstrings", "Glutes"])!.weight).toBe(147.5); // 7 rounds to 7.5
    expect(run(hist(sets(3, 12, 140)), range, "Barbell", ["Lower back"])!.weight).toBe(147.5);
    expect(run(hist(sets(3, 12, 200)))!.weight).toBe(205);
  });

  it("unknown muscles count as upper body", () => {
    expect(suggest(hist(sets(3, 12, 200)), range, "Barbell", undefined, NOW)!.weight).toBe(205);
    expect(run(hist(sets(3, 12, 200)), range, "Barbell", [])!.weight).toBe(205);
  });

  it("small weights never step below the equipment minimum", () => {
    expect(run(hist(sets(3, 12, 20)))!.weight).toBe(22.5);
    expect(run(hist(sets(3, 12, 20)), range, "Barbell", LOWER)!.weight).toBe(22.5);
    expect(run(hist(sets(3, 12, 30)), range, "Machine/Cable", LOWER)!.weight).toBe(32.5);
    expect(run(hist(sets(3, 12, 12)), range, "Kettlebell")!.weight).toBe(14);
  });

  it("dumbbell 10 kg, all sets 12 -> 11 kg x 8", () => {
    expect(run(hist(sets(3, 12, 10)), range, "Dumbbell")).toMatchObject({ sets: 3, weight: 11, reps: 8 });
  });

  it("rounds the percentage step to the plate step", () => {
    expect(run(hist(sets(3, 12, 60)), range, "Dumbbell", LOWER)!.weight).toBe(63);
    expect(run(hist(sets(3, 12, 50)), range, "Dumbbell")!.weight).toBe(51);
  });
});

describe("missed reps", () => {
  it("80x7 @ RIR 0 once -> hold 80, aim for 8", () => {
    const s = run(hist(sets(3, 7, 80, 0)))!;
    expect(s).toMatchObject({ weight: 80, reps: 8 });
    expect(s.reason).toBe("Stay at 80 and aim for 8+ reps on every set.");
  });

  it("a miss is judged on the typical set, not the weakest one", () => {
    // 9/9/7: one weak set is not a miss, so add a rep.
    expect(run(hist([...sets(2, 9, 80), { reps: 7, weight: 80 }]))).toMatchObject({ weight: 80, reps: 10 });
    // 9/7/7: a miss.
    expect(run(hist([{ reps: 9, weight: 80 }, ...sets(2, 7, 80)]))).toMatchObject({ weight: 80, reps: 8 });
  });

  it("two misses in a row -> drop about 5%, rounded to the plate step", () => {
    const s = run(hist(sets(3, 7, 80, 0), sets(3, 7, 80, 0)))!;
    expect(s).toMatchObject({ weight: 75, reps: 8 });
    expect(s.reason).toBe("Missed 8 reps in 2 of the last 2 sessions. Drop to 75 and rebuild.");
    // Without RIR too.
    expect(run(hist(sets(3, 6, 100), sets(3, 7, 100)))!.weight).toBe(95);
  });

  it("misses in 2 of the last 3 sessions drop, with a good session between them", () => {
    const s = run(hist(sets(3, 7, 80, 0), sets(3, 9, 80), sets(3, 7, 80)))!;
    expect(s).toMatchObject({ weight: 75, reps: 8 });
    expect(s.reason).toBe("Missed 8 reps in 2 of the last 3 sessions. Drop to 75 and rebuild.");
  });

  it("one miss in the last 3 holds the weight", () => {
    expect(run(hist(sets(3, 9, 80), sets(3, 10, 80), sets(3, 7, 80)))).toMatchObject({ weight: 80, reps: 8 });
  });

  it("no drop when the latest session hit the range, even after earlier misses", () => {
    expect(run(hist(sets(3, 7, 80), sets(3, 7, 80), sets(3, 8, 80)))).toMatchObject({ weight: 80, reps: 9 });
  });

  it("only the last 3 sessions count", () => {
    // Misses 4 and 1 sessions back: only one is in the last 3, so hold.
    expect(run(hist(sets(3, 7, 80), sets(3, 10, 80), sets(3, 10, 80), sets(3, 7, 80)))!.weight).toBe(80);
  });

  it("misses older than 6 weeks do not count", () => {
    expect(run([at(43, sets(3, 7, 80)), at(3, sets(3, 7, 80))])!.weight).toBe(80);
    expect(run([at(42, sets(3, 7, 80)), at(3, sets(3, 7, 80))])!.weight).toBe(75);
  });

  it("the earlier miss must be at the same weight, so a new weight after a drop gets its own first try", () => {
    // 85 missed, then 80 missed: hold 80 (no second drop straight away).
    expect(run(hist(sets(3, 7, 85), sets(3, 7, 80)))!.weight).toBe(80);
    expect(run(hist(sets(3, 7, 85), sets(3, 7, 85)))!.weight).toBe(80);
    expect(run(hist(sets(3, 7, 75), sets(3, 7, 80)))!.weight).toBe(80);
    expect(run(hist(sets(3, 9, 80), sets(3, 7, 80)))!.weight).toBe(80);
  });

  it("the drop is always at least one step and never to zero", () => {
    expect(run(hist(sets(3, 6, 10), sets(3, 6, 10)), range, "Dumbbell")!.weight).toBe(9);
    expect(run(hist(sets(3, 6, 2.5), sets(3, 6, 2.5)))!.weight).toBe(2.5);
  });

  it("bodyweight holds the reps target after misses", () => {
    expect(run(hist(sets(3, 6, 0), sets(3, 6, 0)), range, "Bodyweight")).toMatchObject({ weight: 0, reps: 8 });
  });
});

describe("falling e1RM", () => {
  it("an e1RM that fell in each of the last 3 sessions drops about 5%", () => {
    const s = run(hist(sets(3, 11, 80), sets(3, 10, 80), sets(3, 9, 80)))!;
    expect(s).toMatchObject({ sets: 3, weight: 75, reps: 8 });
    expect(s.reason).toBe("Estimated strength fell 3 sessions in a row. Drop to 75 and rebuild.");
    // With RIR: 80x10 at RIR 2, 1, then 0.
    expect(run(hist(sets(3, 10, 80, 2), sets(3, 10, 80, 1), sets(3, 10, 80, 0)))!.weight).toBe(75);
  });

  it("needs a strict fall across 3 sessions in the window", () => {
    expect(run(hist(sets(3, 10, 80), sets(3, 10, 80), sets(3, 9, 80)))).toMatchObject({ weight: 80, reps: 10 });
    expect(run(hist(sets(3, 10, 80), sets(3, 9, 80)))).toMatchObject({ weight: 80, reps: 10 });
    expect(run([at(45, sets(3, 11, 80)), at(10, sets(3, 10, 80)), at(3, sets(3, 9, 80))])).toMatchObject({ weight: 80, reps: 10 });
  });

  it("a rise after a weight increase is not a fall", () => {
    expect(run(hist(sets(3, 12, 100), sets(3, 8, 102.5), sets(3, 9, 102.5)))).toMatchObject({ weight: 102.5, reps: 10 });
  });
});

describe("falling e1RM across weights", () => {
  it("does not drop again before a new weight has had its first try", () => {
    // 85x7, 80x7, 75x8: the e1RM fell, but each session was at a new weight.
    const s = run(hist(sets(3, 7, 85), sets(3, 7, 80), sets(3, 8, 75)))!;
    expect(s.weight).toBeGreaterThanOrEqual(75);
    expect(s.reason).not.toMatch(/fell 3 sessions/);
  });

  it("still drops when the fall is at one weight", () => {
    expect(run(hist(sets(3, 9, 80, 2), sets(3, 9, 80, 1), sets(3, 9, 80, 0)))!.weight).toBe(75);
  });
});

describe("hitting the target exactly", () => {
  it("holds the weight at the range minimum with RIR 2", () => {
    expect(run(hist(sets(3, 8, 100, 2)))!.weight).toBe(100);
    expect(run(hist(sets(3, 8, 62.5, 2)))!.weight).toBe(62.5);
    expect(run(hist(sets(3, 8, 22, 2)), range, "Dumbbell")!.weight).toBe(22);
    expect(run(hist(sets(3, 8, 80, 2)))!.weight).toBe(80);
  });
});

describe("invalid dates", () => {
  it("an invalid date string falls back to the latest session", () => {
    const bad: LoggedSession = { date: "not a date", sets: sets(3, 10, 80) };
    expect(run([bad])).toMatchObject({ weight: 80, reps: 11 });
  });
});

describe("time off", () => {
  it("14 to 27 days since the last session: about 95%", () => {
    const s = run([at(14, sets(3, 10, 100))])!;
    expect(s).toMatchObject({ sets: 3, weight: 95, reps: 8 });
    expect(s.reason).toBe("Back after 2 weeks. Start at 95%.");
    expect(run([at(21, sets(3, 10, 100))])!.reason).toBe("Back after 3 weeks. Start at 95%.");
    expect(run([at(27, sets(3, 10, 100))])!.weight).toBe(95);
    expect(run([at(14, sets(3, 10, 80))])!.weight).toBe(75); // 76 rounds to the 2.5 step
    expect(run([at(14, sets(3, 10, 13))], range, "Dumbbell")!.weight).toBe(12);
  });

  it("13 days is not time off", () => {
    const s = run([at(13, sets(3, 10, 100))])!;
    expect(s).toMatchObject({ weight: 100, reps: 11 });
    expect(s.timeOff).toBeUndefined();
  });

  it("28 to 55 days: about 90%", () => {
    const s = run([at(28, sets(3, 12, 100))])!;
    expect(s).toMatchObject({ weight: 90, reps: 8 });
    expect(s.reason).toBe("Back after 4 weeks. Start at 90%.");
    expect(s.timeOff).toBe(true);
    expect(run([at(55, sets(3, 12, 100))])!.weight).toBe(90);
  });

  it("56+ days: about 80%", () => {
    const s = run([at(56, sets(3, 12, 100))])!;
    expect(s).toMatchObject({ weight: 80, reps: 8 });
    expect(s.reason).toBe("Back after 8 weeks. Start at 80%.");
  });

  it("with nothing in the last 6 weeks, the most recent session still counts, at 80%", () => {
    const s = run([at(90, sets(3, 7, 100)), at(60, sets(3, 7, 100))])!;
    expect(s).toMatchObject({ weight: 80, reps: 8 });
    expect(s.reason).toBe("Back after 8 weeks. Start at 80%.");
  });

  it("time off wins over a drop", () => {
    expect(run([at(20, sets(3, 7, 80)), at(16, sets(3, 7, 80))])!.weight).toBe(75);
  });

  it("very light weights stay at one step", () => {
    expect(run([at(30, sets(3, 10, 2.5))])!.weight).toBe(2.5);
  });

  it("bodyweight scales the reps instead", () => {
    expect(run([at(30, sets(3, 12, 0))], range, "Bodyweight")).toMatchObject({ weight: 0, reps: 11, timeOff: true });
    expect(run([at(15, sets(3, 1, 0))], range, "Bodyweight")).toMatchObject({ weight: 0, reps: 1 });
  });
});

describe("bodyweight and bands", () => {
  it("at or past the top of the range always targets the typical reps + 1", () => {
    const at12 = run(hist(sets(3, 12, 0)), range, "Bodyweight")!;
    expect(at12).toMatchObject({ weight: 0, reps: 13 });
    expect(at12.reason).toBe("Hit 12 on every set. Add a rep.");
    const past = sets(3, 13, 0);
    const s = run(hist(past), range, "Bodyweight")!;
    expect(s).toMatchObject({ sets: 3, weight: 0, reps: 14 });
    expect(repeatsLast(s, past)).toBe(false);
    expect(run(hist([{ reps: 15, weight: 0 }, { reps: 13, weight: 0 }]), range, "Bands")!.reps).toBe(14);
    const most = run(hist([...sets(2, 12, 0), { reps: 10, weight: 0 }]), range, "Bodyweight")!;
    expect(most).toMatchObject({ reps: 13 });
    expect(most.reason).toBe("Hit 12 on most sets. Add a rep.");
  });

  it("reps to spare never add weight", () => {
    expect(run(hist(sets(3, 10, 0, 5)), range, "Bodyweight")).toMatchObject({ weight: 0, reps: 12 });
    expect(run(hist(sets(3, 12, 0, 5)), range, "Bodyweight")).toMatchObject({ weight: 0, reps: 13 });
  });

  it("no drop and no falling-e1RM rule without a weight step", () => {
    expect(run(hist(sets(3, 11, 0), sets(3, 10, 0), sets(3, 9, 0)), range, "Bodyweight")).toMatchObject({ weight: 0, reps: 10 });
  });
});

describe("empty history", () => {
  it("null with no sessions or only warm-ups, and warm-up-only sessions are skipped", () => {
    expect(run([])).toBeNull();
    expect(run(hist([{ reps: 10, weight: 20, is_warmup: true }]))).toBeNull();
    expect(run(hist(sets(3, 10, 100), [{ reps: 10, weight: 20, is_warmup: true }]))).toMatchObject({ weight: 100, reps: 11 });
  });
});
