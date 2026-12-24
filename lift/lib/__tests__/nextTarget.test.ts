import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, LEGACY_NEXT_TARGETS_KEY } from "../offline/db";
import { clearNextTargets, nextTargetFor, nextTargetMap, setNextTarget, undoNextTarget } from "../nextTarget";

const NOW = new Date("2026-12-22T12:00:00Z");
const target = { sets: 3, reps: 8, weight: 37.5, reason: "Drop to 37.5 and rebuild." };
const stored = () => nextTargetMap();
const queued = async () => (await db.outbox.orderBy("seq").toArray()).filter((o) => o.table === "next_targets").map((o) => [o.op, o.row]);

beforeEach(async () => {
  await Promise.all([db.meta.clear(), db.next_targets.clear(), db.outbox.clear()]);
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

  it("keeps the busy-week and time-off flags and drops unknown fields", () => {
    const t = { ...map.lift, held: true, timeOff: true, extra: "x" };
    expect(nextTargetFor({ lift: t }, "lift", undefined)).toEqual({ ...map.lift, held: true, timeOff: true });
    expect(nextTargetFor({ lift: { ...map.lift, held: "yes" } }, "lift", undefined)).toEqual(map.lift);
  });
});

describe("setNextTarget, undoNextTarget and clearNextTargets", () => {
  it("keeps one target per lift, next to the others", async () => {
    await setNextTarget("a", target, NOW);
    const b = await setNextTarget("b", { ...target, sets: 4 }, NOW);
    expect(b).toEqual({ ...target, sets: 4, set_at: NOW.toISOString() });
    expect(Object.keys(await stored())).toEqual(["a", "b"]);
  });

  it("Undo drops only the target it set", async () => {
    const first = await setNextTarget("a", target, NOW);
    const again = await setNextTarget("a", { ...target, reps: 9 }, new Date(NOW.getTime() + 1000));
    await undoNextTarget("a", first.set_at);
    expect(await stored()).toHaveProperty("a", again);
    await undoNextTarget("a", again.set_at);
    expect(await stored()).toEqual({});
  });

  it("clears the logged lifts and writes nothing when none had a target", async () => {
    await setNextTarget("a", target, NOW);
    await setNextTarget("b", target, NOW);
    await clearNextTargets(["a", "c"]);
    expect(Object.keys(await stored())).toEqual(["b"]);
    await db.next_targets.clear();
    await db.outbox.clear();
    await clearNextTargets(["a"]);
    expect(await db.next_targets.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("starts over from a malformed stored row", async () => {
    await db.next_targets.put({ exercise_id: "a", target: "junk" as never, updated_at: "junk" });
    await setNextTarget("a", target, NOW);
    expect(Object.keys(await stored())).toEqual(["a"]);
    expect((await db.next_targets.get("a"))!.updated_at).toBe(NOW.toISOString());
  });

  it("never writes the old meta key", async () => {
    const a = await setNextTarget("a", target, NOW);
    await undoNextTarget("a", a.set_at);
    expect(await db.meta.get(LEGACY_NEXT_TARGETS_KEY)).toBeUndefined();
  });
});

describe("sync", () => {
  it("Use queues the row for upload, its change time being the Use time", async () => {
    const t = await setNextTarget("a", target, NOW);
    expect(await db.next_targets.get("a")).toEqual({ exercise_id: "a", target: t, updated_at: NOW.toISOString() });
    expect(await queued()).toEqual([["upsert", { exercise_id: "a", target: t, updated_at: NOW.toISOString() }]]);
  });

  it("a clear keeps the row with no target, later than the Use, and queues it", async () => {
    const t = await setNextTarget("a", target, NOW);
    await clearNextTargets(["a"], undefined, new Date(NOW.getTime() + 60_000));
    const row = { exercise_id: "a", target: null, updated_at: "2026-12-22T12:01:00.000Z" };
    expect(await db.next_targets.get("a")).toEqual(row);
    expect(await queued()).toEqual([["upsert", { exercise_id: "a", target: t, updated_at: t.set_at }], ["upsert", row]]);
  });

  it("a clear or a second Use never shares the time of the change before it, even with the device clock behind", async () => {
    const t = await setNextTarget("a", target, NOW);
    await clearNextTargets(["a"], t.set_at, new Date(NOW.getTime() - 5000));
    const cleared = (await db.next_targets.get("a"))!;
    expect(Date.parse(cleared.updated_at)).toBe(NOW.getTime() + 1);
    const again = await setNextTarget("a", target, new Date(NOW.getTime() - 5000));
    expect(Date.parse(again.set_at)).toBe(NOW.getTime() + 2);
  });

  it("Undo of a target already cleared or replaced queues nothing", async () => {
    const a = await setNextTarget("a", target, NOW);
    await setNextTarget("a", { ...target, reps: 9 }, new Date(NOW.getTime() + 1000));
    await db.outbox.clear();
    await undoNextTarget("a", a.set_at);
    expect(await db.outbox.count()).toBe(0);
  });

  it("the same lift twice in one clear gives one row and one queued item", async () => {
    await setNextTarget("a", target, NOW);
    await db.outbox.clear();
    await clearNextTargets(["a", "a"]);
    expect(await queued()).toHaveLength(1);
  });

  it("nextTargetMap leaves out cleared rows and keeps ids named like Object members as own keys", async () => {
    await setNextTarget("__proto__", target, NOW);
    await db.next_targets.put({ exercise_id: "gone", target: null, updated_at: NOW.toISOString() });
    const map = await stored();
    expect(Object.keys(map)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
  });
});
