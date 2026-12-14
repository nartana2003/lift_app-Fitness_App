import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { nextRenameTime, renameExercise } from "../renames";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

const queued = async () => (await db.outbox.orderBy("seq").toArray()).map((o) => ({ table: o.table, op: o.op, row: o.row }));

describe("renameExercise", () => {
  it("saves the trimmed name in its own table and queues it for sync", async () => {
    await renameExercise("squat", "  Back Squat ");
    const row = (await db.exercise_renames.get("squat"))!;
    expect(row.name).toBe("Back Squat");
    expect(Number.isNaN(Date.parse(row.updated_at))).toBe(false);
    expect(await queued()).toEqual([{ table: "exercise_renames", op: "upsert", row }]);
    // Nothing goes to the old meta key any more.
    expect(await db.meta.get("renames")).toBeUndefined();
  });

  it("works the same for a custom exercise id", async () => {
    await renameExercise("custom-abc", "My Fly");
    expect((await db.exercise_renames.get("custom-abc"))?.name).toBe("My Fly");
  });

  it("a reset keeps a row with no name and queues it, so it reaches other devices", async () => {
    await renameExercise("squat", "Back Squat");
    await renameExercise("squat", null);
    const row = (await db.exercise_renames.get("squat"))!;
    expect(row.name).toBeNull();
    const out = await queued();
    expect(out.map((o) => o.row.name)).toEqual(["Back Squat", null]);
    // The reset is always later than the rename it replaces.
    expect(Date.parse(out[1].row.updated_at as string)).toBeGreaterThan(Date.parse(out[0].row.updated_at as string));
  });

  it("an empty or blank name is a reset", async () => {
    await renameExercise("squat", "");
    await renameExercise("bench", "   ");
    expect((await db.exercise_renames.get("squat"))?.name).toBeNull();
    expect((await db.exercise_renames.get("bench"))?.name).toBeNull();
  });

  it("a change made here beats a row from a device whose clock runs ahead", async () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    await db.exercise_renames.put({ exercise_id: "squat", name: "From the other phone", updated_at: future });
    await renameExercise("squat", "Mine");
    expect(Date.parse((await db.exercise_renames.get("squat"))!.updated_at)).toBe(Date.parse(future) + 1);
  });
});

describe("nextRenameTime", () => {
  const now = new Date("2026-12-01T10:00:00.000Z");
  it("is now when there is no earlier change, or it is older", () => {
    expect(nextRenameTime(undefined, now)).toBe("2026-12-01T10:00:00.000Z");
    expect(nextRenameTime("2026-11-01T00:00:00.000Z", now)).toBe("2026-12-01T10:00:00.000Z");
    expect(nextRenameTime("junk", now)).toBe("2026-12-01T10:00:00.000Z");
  });

  it("is just after an earlier change that is not older than now", () => {
    expect(nextRenameTime("2026-12-01T10:00:00.000Z", now)).toBe("2026-12-01T10:00:00.001Z");
    expect(nextRenameTime("2026-12-02T00:00:00.000Z", now)).toBe("2026-12-02T00:00:00.001Z");
  });
});
