import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { catchUpWeekFromRemote, cleanCatchUpData, isPerExercise, MAX_WEEK_BYTES, obsoleteDeadLetters, perKeyColumn, toRemoteRow, weekTooBig } from "../remote";
import { deadLetterKey } from "../sync";

// catch_up_weeks (migration 0009) row mapping: what is sent, what a pulled or
// imported week may hold, and how its queued writes are matched.

const UID = "11111111-1111-4111-8111-111111111111";
const AT = "2026-10-14T10:00:00.000Z";
const item = { exercise_id: "bench", muscle: "Chest", date: "2026-10-16", sets: 3, reason: "Brings Chest to target", in_routine: false, also: ["Triceps"] };
const data = {
  plan: { trainingDays: ["2026-10-14", "2026-10-16"], additions: [item] },
  swaps: { "2026-10-16|bench": "fly" },
  added: { "2026-10-16": { routine_id: "r2", sets: 3, base_id: "r1", base_sig: "[]", extra: [{ exercise_id: "fly", target_sets: 3, target_reps: "10" }] } },
  done: ["2026-10-16|bench"],
};

describe("cleanCatchUpData", () => {
  it("keeps a well-formed week as it is", () => {
    expect(cleanCatchUpData(data)).toEqual(data);
  });

  it("is an empty week for anything that is not an object", () => {
    for (const v of [null, undefined, 3, "x", []]) expect(cleanCatchUpData(v)).toEqual({ plan: null, swaps: {}, added: {}, done: [] });
  });

  it("drops bad entries one by one, never the whole week", () => {
    const out = cleanCatchUpData({
      plan: {
        trainingDays: ["2026-10-16", "2026-10-16", "nope", 4],
        additions: [item, { ...item, muscle: "Wings" }, { ...item, sets: 0 }, { ...item, sets: 2.5 }, { ...item, date: "x" }, null, { ...item, also: ["Chest", "Tail"], reason: 5 }],
      },
      swaps: { a: "b", c: 4, d: "", [`${"k".repeat(300)}`]: "x" },
      added: { "2026-10-16": { routine_id: "r", sets: 2, base_sig: "x", extra: [] }, "2026-10-17": { routine_id: "", sets: 1 }, nope: { routine_id: "r", sets: 1 }, "2026-10-18": { routine_id: "r", sets: -1 } },
      done: ["a", "a", 3],
      extra: "ignored",
    });
    expect(out.plan).toEqual({ trainingDays: ["2026-10-16"], additions: [item, { ...item, also: ["Chest"], reason: "" }] });
    expect(out.swaps).toEqual({ a: "b" });
    // Without an original, a day keeps only its routine and sets.
    expect(out.added).toEqual({ "2026-10-16": { routine_id: "r", sets: 2 } });
    expect(out.done).toEqual(["a"]);
  });

  it("drops bad extra exercises of a copy and caps the sizes", () => {
    const out = cleanCatchUpData({
      plan: { trainingDays: [], additions: Array.from({ length: 100 }, () => item) },
      added: { "2026-10-16": { routine_id: "r2", sets: 3, base_id: "r1", extra: [{ exercise_id: "fly", target_sets: 3, target_reps: "10" }, { exercise_id: "x", target_sets: 0, target_reps: "8" }, "junk"] } },
      done: Array.from({ length: 500 }, (_, i) => `k${i}`),
    });
    expect(out.plan!.additions).toHaveLength(60);
    expect(out.added["2026-10-16"].extra).toEqual([{ exercise_id: "fly", target_sets: 3, target_reps: "10" }]);
    expect(out.done).toHaveLength(200);
  });
});

describe("copy records, unmet sets and the size cap", () => {
  it("keeps copy_sig, plus marks and the sets that did not fit; drops bad ones", () => {
    const out = cleanCatchUpData({
      plan: { trainingDays: [], additions: [], unmet: [{ muscle: "Back", sets: 5 }, { muscle: "Wings", sets: 2 }, { muscle: "Chest", sets: 0 }, { muscle: "Calves", sets: 1.5 }] },
      added: { "2026-10-16": { routine_id: "r2", sets: 3, base_id: "r1", copy_sig: "sig", extra: [{ exercise_id: "a", target_sets: 2, target_reps: "8", plus: true }, { exercise_id: "b", target_sets: 1, target_reps: "8", plus: "yes" }] } },
    });
    expect(out.plan!.unmet).toEqual([{ muscle: "Back", sets: 5 }, { muscle: "Calves", sets: 1.5 }]);
    expect(out.added["2026-10-16"]).toEqual({ routine_id: "r2", sets: 3, base_id: "r1", copy_sig: "sig", extra: [{ exercise_id: "a", target_sets: 2, target_reps: "8", plus: true }, { exercise_id: "b", target_sets: 1, target_reps: "8" }] });
  });

  it("weekTooBig is true past MAX_WEEK_BYTES, counting bytes not characters", () => {
    expect(weekTooBig(data)).toBe(false);
    expect(weekTooBig({ done: ["x".repeat(MAX_WEEK_BYTES)] })).toBe(true);
    expect(weekTooBig({ done: ["\u00e9".repeat(MAX_WEEK_BYTES / 2)] })).toBe(true);
  });
});

describe("catchUpWeekFromRemote", () => {
  it("maps a server row and cleans its data", () => {
    expect(catchUpWeekFromRemote({ week: "2026-10-12", data, updated_at: "2026-10-14T10:00:00+00:00", user_id: UID })).toEqual({ week: "2026-10-12", data, updated_at: AT });
    expect(catchUpWeekFromRemote({ week: "2026-10-12", data: "junk", updated_at: AT })!.data.plan).toBeNull();
  });

  it("is null without a valid week or change time", () => {
    expect(catchUpWeekFromRemote({ week: "nope", data, updated_at: AT })).toBeNull();
    expect(catchUpWeekFromRemote({ week: "2026-10-12", data, updated_at: "later" })).toBeNull();
  });
});

describe("sending and matching", () => {
  it("sends only its own columns, owned by the user, with the data cleaned", () => {
    expect(toRemoteRow("catch_up_weeks", { week: "2026-10-12", data: { ...data, swaps: { a: 1 } }, updated_at: AT, extra: 1 }, UID)).toEqual({
      user_id: UID,
      week: "2026-10-12",
      data: { ...data, swaps: {} },
      updated_at: AT,
    });
  });

  it("is a per-key table keyed by week", () => {
    expect(isPerExercise("catch_up_weeks")).toBe(true);
    expect(perKeyColumn("catch_up_weeks")).toBe("week");
    expect(perKeyColumn("exercise_media")).toBe("exercise_id");
  });

  it("a newer write of the same week makes an older dead letter obsolete; another week does not", () => {
    const letter = { table: "catch_up_weeks" as const, op: "upsert" as const, row: { week: "2026-10-12", data, updated_at: AT } };
    const same = { table: "catch_up_weeks" as const, op: "upsert" as const, row: { week: "2026-10-12", data, updated_at: "2026-10-15T00:00:00.000Z" } };
    const other = { ...same, row: { ...same.row, week: "2026-10-19" } };
    expect(obsoleteDeadLetters([letter], [same]).size).toBe(1);
    expect(obsoleteDeadLetters([letter], [other]).size).toBe(0);
  });

  it("a dead letter's key names its week", () => {
    expect(deadLetterKey({ table: "catch_up_weeks", op: "upsert", row: { week: "2026-10-12" }, at: AT })).toBe(`catch_up_weeks|upsert|2026-10-12|${AT}`);
  });
});
