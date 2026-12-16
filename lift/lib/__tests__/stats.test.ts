import { describe, expect, it } from "vitest";
import realCatalogue from "../../data/exercises.json";
import type { PeriodStats } from "../stats";
import { buildContext, promptData, ruleRecap, validateInput } from "../ai/summary";
import type { Exercise } from "../exercises";
import { buildSummaryBody, toBaseStats } from "../../components/progress/RecapCard";

const CAT = realCatalogue as unknown as Exercise[];
const BY_ID = new Map(CAT.map((e) => [e.id, e]));

const stats = (over: Partial<PeriodStats> = {}): PeriodStats => ({
  sessions: 2,
  duration_sec: 7200,
  volume: 5400,
  sets_by_muscle: { Chest: 6 },
  workout_days: [],
  ...over,
});

// The Progress skip statistics were removed, so the recap body always reports no skipped or moved days.
describe("weekly/monthly recap body", () => {
  it("toBaseStats reports zero skipped and moved days", () => {
    expect(toBaseStats(stats())).toMatchObject({ skipped: 0, moved: 0 });
  });

  it("buildSummaryBody sends the stats with zero skips and no skip reasons", () => {
    const b = buildSummaryBody("week", "kg", stats(), stats({ sessions: 1 }), []);
    expect(b.current).toEqual({ sessions: 2, duration_sec: 7200, volume: 5400, sets_by_muscle: { Chest: 6 }, skipped: 0, moved: 0 });
    expect(b.current).not.toHaveProperty("skip_reasons");
    expect(b.previous).toMatchObject({ sessions: 1, skipped: 0, moved: 0 });
  });

  it("the route accepts the body and the rule recap does not mention changed days", () => {
    const body = buildSummaryBody("week", "kg", stats(), stats({ sessions: 1 }), []);
    const r = validateInput(JSON.parse(JSON.stringify(body)), BY_ID);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ctx = buildContext(r.input, CAT);
    expect(promptData(ctx).current).toMatchObject({ skipped: 0, moved: 0, skip_reasons: {} });
    expect(ruleRecap(ctx).join(" ")).not.toMatch(/planned day/);
  });
});

describe("monthTargets", () => {
  it("scales weekly targets by days in the month / 7", async () => {
    const { monthTargets } = await import("../stats");
    expect(monthTargets({ Chest: 10, Back: 12 }, new Date(2026, 9, 14))).toEqual({ Chest: 44, Back: 53 });
    expect(monthTargets({ Chest: 10 }, new Date(2026, 1, 3))).toEqual({ Chest: 40 });
  });
});
