import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { cleanNextTarget, isPerExercise, legacyNextTargets, nextTargetFromRemote, obsoleteDeadLetters, perKeyColumn, toRemoteRow } from "../remote";
import { deadLetterKey } from "../sync";

// next_targets (migration 0012) row mapping: what is sent, what a pulled row may
// hold, and how its queued writes are matched.

const UID = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-22T12:00:00.000Z";
const T = { sets: 3, reps: 8, weight: 37.5, reason: "Drop to 37.5 and rebuild.", set_at: AT };

describe("cleanNextTarget", () => {
  it("keeps a well-formed target, with its flags, and drops unknown fields", () => {
    expect(cleanNextTarget(T)).toEqual(T);
    expect(cleanNextTarget({ ...T, held: true, timeOff: true, junk: { a: 1 } })).toEqual({ ...T, held: true, timeOff: true });
    expect(cleanNextTarget({ ...T, held: 1, timeOff: "yes" })).toEqual(T);
    // A bodyweight target (0) and the most sets allowed.
    expect(cleanNextTarget({ ...T, weight: 0, sets: 20 })).toEqual({ ...T, weight: 0, sets: 20 });
  });

  it("keeps the Use time exactly as stored, so Undo still finds it", () => {
    expect(cleanNextTarget({ ...T, set_at: "2026-12-22T12:00:00Z" })?.set_at).toBe("2026-12-22T12:00:00Z");
  });

  it("is null for anything malformed", () => {
    const bads: unknown[] = [
      null,
      undefined,
      "x",
      5,
      [T],
      { ...T, sets: 0 },
      { ...T, sets: 21 },
      { ...T, sets: 2.5 },
      { ...T, sets: "3" },
      { ...T, reps: 0 },
      { ...T, reps: Infinity },
      { ...T, weight: -1 },
      { ...T, weight: NaN },
      { ...T, weight: "40" },
      { ...T, reason: null },
      { ...T, set_at: 123 },
    ];
    for (const bad of bads) expect(cleanNextTarget(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("nextTargetFromRemote", () => {
  it("maps a server row, the change time made canonical", () => {
    expect(nextTargetFromRemote({ user_id: UID, exercise_id: "bench", target: { ...T, junk: 1 }, updated_at: "2026-12-22T12:00:00+00:00" })).toEqual({
      exercise_id: "bench",
      target: T,
      updated_at: AT,
    });
  });

  it("a row with no target is a clear", () => {
    expect(nextTargetFromRemote({ exercise_id: "bench", target: null, updated_at: AT })).toEqual({ exercise_id: "bench", target: null, updated_at: AT });
    expect(nextTargetFromRemote({ exercise_id: "bench", updated_at: AT })).toEqual({ exercise_id: "bench", target: null, updated_at: AT });
  });

  it("ignores a row with no exercise, no valid change time, a malformed target or a Use time that is not a time", () => {
    for (const r of [
      { target: T, updated_at: AT },
      { exercise_id: "", target: T, updated_at: AT },
      { exercise_id: 5, target: T, updated_at: AT },
      { exercise_id: "bench", target: T, updated_at: "soon" },
      { exercise_id: "bench", target: T },
      { exercise_id: "bench", target: { ...T, sets: 0 }, updated_at: AT },
      { exercise_id: "bench", target: "x", updated_at: AT },
      { exercise_id: "bench", target: { ...T, set_at: "garbage" }, updated_at: AT },
    ])
      expect(nextTargetFromRemote(r), JSON.stringify(r)).toBeNull();
  });
});

describe("legacyNextTargets", () => {
  it("turns the old meta map into rows, each changed at its Use time", () => {
    expect(legacyNextTargets({ bench: T, squat: { ...T, set_at: "2026-12-20T09:00:00Z" } })).toEqual([
      { exercise_id: "bench", target: T, updated_at: AT },
      { exercise_id: "squat", target: { ...T, set_at: "2026-12-20T09:00:00Z" }, updated_at: "2026-12-20T09:00:00.000Z" },
    ]);
  });

  it("drops malformed entries and anything that is not a map", () => {
    expect(legacyNextTargets({ a: null, b: { ...T, reps: 0 }, c: { ...T, set_at: "x" }, "": T })).toEqual([]);
    for (const v of [undefined, null, "x", 5, [T]]) expect(legacyNextTargets(v)).toEqual([]);
  });
});

describe("sending and matching", () => {
  it("sends only its own columns, owned by the user, with the target cleaned", () => {
    expect(toRemoteRow("next_targets", { exercise_id: "bench", target: { ...T, junk: 1 }, updated_at: AT, extra: 1 }, UID)).toEqual({
      user_id: UID,
      exercise_id: "bench",
      target: T,
      updated_at: AT,
    });
  });

  it("sends a clear, or a target the device somehow holds malformed, as no target", () => {
    expect(toRemoteRow("next_targets", { exercise_id: "bench", target: null, updated_at: AT }, UID).target).toBeNull();
    expect(toRemoteRow("next_targets", { exercise_id: "bench", target: { ...T, sets: 0 }, updated_at: AT }, UID).target).toBeNull();
  });

  it("is a per-key table keyed by exercise id", () => {
    expect(isPerExercise("next_targets")).toBe(true);
    expect(perKeyColumn("next_targets")).toBe("exercise_id");
  });

  it("a newer write of the same lift makes an older dead letter obsolete; another lift, or a rename of the same id, does not", () => {
    const letter = { table: "next_targets" as const, op: "upsert" as const, row: { exercise_id: "bench", target: T, updated_at: AT } };
    const clear = { table: "next_targets" as const, op: "upsert" as const, row: { exercise_id: "bench", target: null, updated_at: "2026-12-23T00:00:00.000Z" } };
    const other = { ...clear, row: { ...clear.row, exercise_id: "squat" } };
    const rename = { table: "exercise_renames" as const, op: "upsert" as const, row: { exercise_id: "bench", name: "B", updated_at: AT } };
    expect(obsoleteDeadLetters([letter], [clear]).size).toBe(1);
    expect(obsoleteDeadLetters([letter], [other]).size).toBe(0);
    expect(obsoleteDeadLetters([letter], [rename]).size).toBe(0);
  });

  it("a dead letter's key names its lift", () => {
    expect(deadLetterKey({ table: "next_targets", op: "upsert", row: { exercise_id: "bench" }, at: AT })).toBe(`next_targets|upsert|bench|${AT}`);
  });
});
