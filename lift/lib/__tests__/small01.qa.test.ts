import { describe, expect, it } from "vitest";
import { applySet, bestsFromHistory, emptyBests, prsForNewSets, setPrs, type SetLike } from "../prs";
import {
  DEFAULT_LIGHTER_PERCENT,
  activeLighterWeek,
  lighterWeekSuggestion,
  type LighterWeek,
} from "../lighterWeek";

const s = (reps: number, weight: number, is_warmup = false): SetLike => ({ reps, weight, is_warmup });
const NOW = new Date("2026-10-26T12:00:00Z");
const rec = (o: Record<string, unknown> = {}) => ({
  kind: "deload",
  headline: "x",
  applied_at: "2026-10-24T00:00:00Z",
  until: "2026-11-01T00:00:00Z",
  ...o,
});
const map = (o: Record<string, unknown> = {}, id = "bench") => ({ [id]: rec(o) });

describe("prsForNewSets QA", () => {
  const hist = () => bestsFromHistory([[s(10, 60), s(8, 60)], [s(5, 80)]]);

  it("empty input gives empty output", () => {
    expect(prsForNewSets([], hist(), true)).toEqual([]);
  });
  it("tie with the best weight is not a weight PR", () => {
    const out = prsForNewSets([s(5, 80)], hist(), true);
    expect(out).toEqual([[]]);
  });
  it("same weight, more reps: reps PR only if weight seen before", () => {
    expect(prsForNewSets([s(11, 60)], hist(), true)[0]).toContain("reps");
    // new weight 70 never lifted: no reps PR
    expect(prsForNewSets([s(3, 70)], hist(), true)[0]).not.toContain("reps");
  });
  it("repeating a PR set: second identical set is no PR", () => {
    const out = prsForNewSets([s(6, 90), s(6, 90), s(6, 90)], hist(), true);
    expect(out[0]).toContain("weight");
    expect(out[1]).toEqual([]);
    // third set can only add the session volume PR (3*540 > best 1080)
    expect(out[2].filter((p) => p !== "volume")).toEqual([]);
  });
  it("bodyweight / zero weight never PR, even with huge reps", () => {
    expect(prsForNewSets([s(500, 0), s(1000, 0)], hist(), true)).toEqual([[], []]);
    expect(prsForNewSets([s(500, 0)], emptyBests(), true)).toEqual([[]]);
  });
  it("negative reps / weight are ignored", () => {
    expect(prsForNewSets([s(-5, 100), s(5, -100)], hist(), true)).toEqual([[], []]);
  });
  it("warmups never PR and do not raise bests for later sets", () => {
    const out = prsForNewSets([s(5, 200, true), s(5, 85)], hist(), true);
    expect(out[0]).toEqual([]);
    expect(out[1]).toContain("weight");
  });
  it("no history: no celebration at all", () => {
    expect(prsForNewSets([s(5, 500), s(5, 600)], emptyBests(), false)).toEqual([[], []]);
  });
  it("hadHistory true but empty bests (e.g. only deleted sets): zero weight bests means any lift is a weight PR", () => {
    const out = prsForNewSets([s(5, 50)], emptyBests(), true);
    expect(out[0]).toContain("weight");
    expect(out[0]).toContain("e1rm");
    // volume PR needs a prior volume > 0
    expect(out[0]).not.toContain("volume");
  });
  it("volume PR given once, to the first set that crosses it", () => {
    const b = bestsFromHistory([[s(10, 50)]]); // vol 500
    const out = prsForNewSets([s(10, 30), s(10, 30), s(10, 30), s(10, 30)], b, true);
    const vols = out.map((p) => p.includes("volume"));
    expect(vols).toEqual([false, true, false, false]); // 300, 600 > 500
  });
  it("warmup sets do not count toward volume PR", () => {
    const b = bestsFromHistory([[s(10, 50)]]);
    const out = prsForNewSets([s(20, 50, true), s(10, 49)], b, true);
    expect(out.flat()).not.toContain("volume");
  });
  it("decimal weights key correctly (kg conversions)", () => {
    const b = bestsFromHistory([[s(8, 22.5)]]);
    expect(prsForNewSets([s(9, 22.5)], b, true)[0]).toContain("reps");
    expect(prsForNewSets([s(9, 22.50000001)], b, true)[0]).not.toContain("reps");
  });
  it("does not mutate input bests or sets", () => {
    const b = hist();
    const snap = JSON.stringify(b);
    const sets = [s(5, 100)];
    const sn2 = JSON.stringify(sets);
    prsForNewSets(sets, b, true);
    expect(JSON.stringify(b)).toBe(snap);
    expect(JSON.stringify(sets)).toBe(sn2);
  });
  it("one entry per input set (fuzz, fixed seed)", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let i = 0; i < 200; i++) {
      const n = Math.floor(rnd() * 12);
      const sets = [...Array(n)].map(() => s(Math.floor(rnd() * 15) - 2, Math.round(rnd() * 120) - 5, rnd() < 0.2));
      const out = prsForNewSets(sets, hist(), rnd() < 0.5);
      expect(out).toHaveLength(n);
      expect(out.flat().filter((p) => p === "volume").length).toBeLessThanOrEqual(1);
    }
  });
  it("matches set-by-set manual ticking (setPrs + applySet)", () => {
    const sets = [s(5, 80), s(6, 80), s(3, 90), s(3, 90)];
    let b = hist();
    const manual = sets.map((x) => {
      const p = setPrs(x, b);
      b = applySet(b, x);
      return p;
    });
    const out = prsForNewSets(sets, hist(), true).map((p) => p.filter((t) => t !== "volume"));
    expect(out).toEqual(manual);
  });
});

describe("activeLighterWeek QA", () => {
  it("returns record with explicit percent and weight", () => {
    expect(activeLighterWeek(map({ deload_percent: 70, deload_weight: 55 }), "bench", NOW)).toEqual({
      percent: 70,
      weight: 55,
      until: "2026-11-01T00:00:00Z",
    });
  });
  it("old record without deload_percent uses default", () => {
    expect(activeLighterWeek(map(), "bench", NOW)).toMatchObject({ percent: DEFAULT_LIGHTER_PERCENT, weight: null });
  });
  it("percent bounds: 40 and 90 kept; 0, 100, 39, 91, fractions, NaN, strings fall back to default", () => {
    for (const p of [40, 90]) expect(activeLighterWeek(map({ deload_percent: p }), "bench", NOW)!.percent).toBe(p);
    for (const p of [0, 100, 39, 91, 55.5, Number.NaN, "70", null, -50, Infinity])
      expect(activeLighterWeek(map({ deload_percent: p }), "bench", NOW)!.percent).toBe(DEFAULT_LIGHTER_PERCENT);
  });
  it("expired or ending exactly now: null", () => {
    expect(activeLighterWeek(map({ until: "2026-10-26T12:00:00Z" }), "bench", NOW)).toBeNull();
    expect(activeLighterWeek(map({ until: "2026-10-25T00:00:00Z" }), "bench", NOW)).toBeNull();
    expect(activeLighterWeek(map({ until: "2026-10-26T12:00:00.001Z" }), "bench", NOW)).not.toBeNull();
  });
  it("not started yet: null; garbage applied_at ignored", () => {
    expect(activeLighterWeek(map({ applied_at: "2026-10-27T00:00:00Z" }), "bench", NOW)).toBeNull();
    expect(activeLighterWeek(map({ applied_at: "garbage" }), "bench", NOW)).not.toBeNull();
    const r = rec();
    delete (r as Record<string, unknown>).applied_at;
    expect(activeLighterWeek({ bench: r }, "bench", NOW)).not.toBeNull();
  });
  it("other exercise, other kind, malformed everything: null", () => {
    expect(activeLighterWeek(map(), "squat", NOW)).toBeNull();
    expect(activeLighterWeek(map({ kind: "swap" }), "bench", NOW)).toBeNull();
    expect(activeLighterWeek(map({ until: 123 }), "bench", NOW)).toBeNull();
    expect(activeLighterWeek(map({ until: "not a date" }), "bench", NOW)).toBeNull();
    for (const bad of [null, undefined, 5, "x", [], [rec()], { bench: null }, { bench: "deload" }, { bench: [] }])
      expect(activeLighterWeek(bad, "bench", NOW)).toBeNull();
  });
  it("prototype keys are not records", () => {
    expect(activeLighterWeek({}, "__proto__", NOW)).toBeNull();
    expect(activeLighterWeek({}, "constructor", NOW)).toBeNull();
    expect(activeLighterWeek({}, "toString", NOW)).toBeNull();
  });
  it("two lifts are independent", () => {
    const m = { ...map({ deload_percent: 50 }, "bench"), ...map({ until: "2026-10-01T00:00:00Z" }, "squat") };
    expect(activeLighterWeek(m, "bench", NOW)!.percent).toBe(50);
    expect(activeLighterWeek(m, "squat", NOW)).toBeNull();
  });
  it("bad saved weight ignored: 0, negative, NaN, over 1000, string", () => {
    for (const w of [0, -5, Number.NaN, 1001, "60", Infinity])
      expect(activeLighterWeek(map({ deload_weight: w }), "bench", NOW)!.weight).toBeNull();
    expect(activeLighterWeek(map({ deload_weight: 1000 }), "bench", NOW)!.weight).toBe(1000);
  });
});

describe("lighterWeekSuggestion QA", () => {
  const range = { min: 8, max: 12 };
  const lw = (o: Partial<LighterWeek> = {}): LighterWeek => ({ percent: 60, weight: null, until: "2026-11-01T00:00:00Z", ...o });
  const work = (n: number, reps: number, weight: number) => [...Array(n)].map(() => ({ reps, weight }));

  it("empty / warmup-only / zero-rep history: null", () => {
    expect(lighterWeekSuggestion([], range, "Barbell", lw())).toBeNull();
    expect(lighterWeekSuggestion([{ reps: 5, weight: 100, is_warmup: true }], range, "Barbell", lw())).toBeNull();
    expect(lighterWeekSuggestion([{ reps: 0, weight: 100 }], range, "Barbell", lw())).toBeNull();
  });
  it("warmups ignored when picking top weight", () => {
    const last = [{ reps: 5, weight: 200, is_warmup: true }, ...work(3, 10, 100)];
    expect(lighterWeekSuggestion(last, range, "Barbell", lw())).toMatchObject({ sets: 3, weight: 60 });
  });
  it("rounds to equipment step", () => {
    // 33 * 0.6 = 19.8 -> 20 (step 2.5)
    expect(lighterWeekSuggestion(work(3, 10, 33), range, "Barbell", lw())!.weight).toBe(20);
    // 41 * 0.6 = 24.6 -> 25
    expect(lighterWeekSuggestion(work(3, 10, 41), range, "Barbell", lw())!.weight).toBe(25);
  });
  it("percent 40 and 90 at limits stay at or below last weight", () => {
    for (const p of [40, 90]) {
      const r = lighterWeekSuggestion(work(3, 10, 100), range, "Barbell", lw({ percent: p }))!;
      expect(r.weight).toBe(p);
      expect(r.weight).toBeLessThanOrEqual(100);
    }
  });
  it("never heavier than last time even when saved weight is bigger", () => {
    expect(lighterWeekSuggestion(work(3, 10, 50), range, "Barbell", lw({ weight: 500 }))!.weight).toBe(50);
  });
  it("saved weight rounds to 2 decimals", () => {
    expect(lighterWeekSuggestion(work(3, 10, 100), range, "Barbell", lw({ weight: 57.3333 }))!.weight).toBe(57.33);
  });
  it("top-weight with all sets equal counts sets; mixed counts only top sets", () => {
    const last = [...work(2, 8, 100), ...work(3, 12, 80)];
    expect(lighterWeekSuggestion(last, range, "Barbell", lw())!.sets).toBe(2);
  });
  it("tiny weight does not round to zero", () => {
    const r = lighterWeekSuggestion(work(3, 10, 2), range, "Barbell", lw({ percent: 40 }))!;
    expect(r.weight).toBeGreaterThan(0);
    expect(r.weight).toBeLessThanOrEqual(2);
  });
  it("bodyweight stays at weight and reps drop, min 1; reps never exceed range min", () => {
    const r = lighterWeekSuggestion(work(3, 10, 0), range, "Body Only", lw({ percent: 90 }))!;
    expect(r.weight).toBe(0);
    expect(r.reps).toBeLessThanOrEqual(range.min);
    expect(r.reps).toBeGreaterThanOrEqual(1);
    expect(lighterWeekSuggestion(work(3, 10, 0), { min: 0, max: 0 }, "Body Only", lw())!.reps).toBe(1);
  });
  it("huge weights stay finite", () => {
    const r = lighterWeekSuggestion(work(1, 5, 1e9), range, "Barbell", lw())!;
    expect(Number.isFinite(r.weight)).toBe(true);
    expect(r.weight).toBeLessThanOrEqual(1e9);
  });
  it("does not mutate last", () => {
    const last = work(2, 10, 100);
    const snap = JSON.stringify(last);
    lighterWeekSuggestion(last, range, "Barbell", lw());
    expect(JSON.stringify(last)).toBe(snap);
  });
});

