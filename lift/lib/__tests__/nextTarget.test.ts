import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { NEXT_TARGETS_KEY, clearNextTargets, nextTargetFor, setNextTarget, undoNextTarget } from "../nextTarget";

const NOW = new Date("2026-12-22T12:00:00Z");
const target = { sets: 3, reps: 8, weight: 37.5, reason: "Drop to 37.5 and rebuild." };
const stored = async () => (await db.meta.get(NEXT_TARGETS_KEY))?.value;

beforeEach(async () => {
  await db.meta.clear();
});

describe("nextTargetFor", () => {
  const map = { lift: { ...target, set_at: NOW.toISOString() } };

  it("gives the lift's target while no session of it started after it was set", () => {
    expect(nextTargetFor(map, "lift", undefined)).toEqual(map.lift);
    expect(nextTargetFor(map, "lift", "2026-12-19T09:00:00Z")).toEqual(map.lift);
    expect(nextTargetFor(map, "lift", "2026-12-22T13:00:00Z")).toBeNull();
    expect(nextTargetFor(map, "other", undefined)).toBeNull();
  });

  it("ignores anything malformed", () => {
    for (const bad of [undefined, null, [], "x", { lift: null }, { lift: { ...map.lift, sets: 0 } }, { lift: { ...map.lift, reps: "8" } }, { lift: { ...map.lift, weight: -1 } }, { lift: { ...map.lift, reason: 1 } }, { lift: { ...target } }])
      expect(nextTargetFor(bad, "lift", undefined)).toBeNull();
    // Inherited keys are not the lift's own.
    expect(nextTargetFor(Object.create(map), "lift", undefined)).toBeNull();
  });
});

describe("setNextTarget, undoNextTarget and clearNextTargets", () => {
  it("keeps one target per lift, next to the others", async () => {
    await setNextTarget("a", target, NOW);
    const b = await setNextTarget("b", { ...target, sets: 4 }, NOW);
    expect(b).toEqual({ ...target, sets: 4, set_at: NOW.toISOString() });
    expect(Object.keys((await stored()) as object)).toEqual(["a", "b"]);
  });

  it("Undo drops only the target it set", async () => {
    const first = await setNextTarget("a", target, NOW);
    const again = await setNextTarget("a", { ...target, reps: 9 }, new Date(NOW.getTime() + 1000));
    await undoNextTarget("a", first.set_at);
    expect((await stored()) as object).toHaveProperty("a", again);
    await undoNextTarget("a", again.set_at);
    expect(await stored()).toEqual({});
  });

  it("clears the logged lifts and writes nothing when none had a target", async () => {
    await setNextTarget("a", target, NOW);
    await setNextTarget("b", target, NOW);
    await db.transaction("rw", db.meta, () => clearNextTargets(["a", "c"]));
    expect(Object.keys((await stored()) as object)).toEqual(["b"]);
    await db.meta.clear();
    await db.transaction("rw", db.meta, () => clearNextTargets(["a"]));
    expect(await db.meta.get(NEXT_TARGETS_KEY)).toBeUndefined();
  });

  it("starts over from a malformed stored value", async () => {
    await db.meta.put({ key: NEXT_TARGETS_KEY, value: "junk" });
    await setNextTarget("a", target, NOW);
    expect(Object.keys((await stored()) as object)).toEqual(["a"]);
  });
});
