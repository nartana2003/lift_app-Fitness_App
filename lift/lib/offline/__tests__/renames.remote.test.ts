import { describe, expect, it } from "vitest";
import { isMissingTable, isNewerRename, LEGACY_RENAME_TIME, legacyRenames, obsoleteDeadLetters, renameFromRemote, renameMap, toRemoteRow } from "../remote";

const UID = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-01T10:00:00.000Z";

describe("exercise_renames on the wire", () => {
  it("sends only its own columns, owned by the user", () => {
    expect(toRemoteRow("exercise_renames", { exercise_id: "squat", name: "Back Squat", updated_at: AT, extra: 1 }, UID)).toEqual({
      user_id: UID,
      exercise_id: "squat",
      name: "Back Squat",
      updated_at: AT,
    });
  });

  it("sends a reset as an explicit null name", () => {
    expect(toRemoteRow("exercise_renames", { exercise_id: "squat", name: null, updated_at: AT }, UID).name).toBeNull();
    expect(toRemoteRow("exercise_renames", { exercise_id: "squat", name: "", updated_at: AT }, UID).name).toBeNull();
  });

  it("other tables are unchanged", () => {
    expect(toRemoteRow("measurements", { id: "m1", type: "waist", value: 80, date: "2026-12-01" }, UID)).toEqual({ id: "m1", type: "waist", value: 80, date: "2026-12-01" });
  });
});

describe("renameFromRemote", () => {
  it("maps a server row, normalising the time to ISO", () => {
    expect(renameFromRemote({ exercise_id: "squat", name: " Back Squat ", updated_at: "2026-12-01T10:00:00+00:00", user_id: UID })).toEqual({
      exercise_id: "squat",
      name: "Back Squat",
      updated_at: AT,
    });
  });

  it("keeps a reset (null or blank name) as a row with no name", () => {
    expect(renameFromRemote({ exercise_id: "squat", name: null, updated_at: AT })).toEqual({ exercise_id: "squat", name: null, updated_at: AT });
    expect(renameFromRemote({ exercise_id: "squat", name: "  ", updated_at: AT })?.name).toBeNull();
  });

  it("drops unusable rows", () => {
    expect(renameFromRemote({ name: "x", updated_at: AT })).toBeNull();
    expect(renameFromRemote({ exercise_id: "", name: "x", updated_at: AT })).toBeNull();
    expect(renameFromRemote({ exercise_id: "squat", name: "x", updated_at: "not a date" })).toBeNull();
    expect(renameFromRemote({ exercise_id: "squat", name: "x" })).toBeNull();
  });
});

describe("isNewerRename", () => {
  it("the later change wins, and a tie goes to the server row (as on the server)", () => {
    expect(isNewerRename({ updated_at: "2026-12-02T00:00:00.000Z" }, { updated_at: AT })).toBe(true);
    expect(isNewerRename({ updated_at: "2026-11-30T00:00:00.000Z" }, { updated_at: AT })).toBe(false);
    expect(isNewerRename({ updated_at: AT }, { updated_at: AT })).toBe(true);
  });

  it("compares times, not text (server and local formats differ)", () => {
    expect(isNewerRename({ updated_at: "2026-12-01T10:00:00.001+00:00" }, { updated_at: AT })).toBe(true);
    expect(isNewerRename({ updated_at: "2026-12-01T10:00:00+00:00" }, { updated_at: AT })).toBe(true);
    expect(isNewerRename({ updated_at: "2026-12-01T10:59:59+01:00" }, { updated_at: AT })).toBe(false);
  });

  it("a copied old rename (oldest time) loses to any real change", () => {
    expect(isNewerRename({ updated_at: "2026-01-01T00:00:00+00:00" }, { updated_at: LEGACY_RENAME_TIME })).toBe(true);
    expect(isNewerRename({ updated_at: LEGACY_RENAME_TIME }, { updated_at: "2026-01-01T00:00:00.000Z" })).toBe(false);
  });

  it("anything beats nothing, and a broken local time", () => {
    expect(isNewerRename({ updated_at: AT }, undefined)).toBe(true);
    expect(isNewerRename({ updated_at: AT }, { updated_at: "junk" })).toBe(true);
  });
});

describe("legacyRenames (the old meta map)", () => {
  it("turns id -> name into rows with the given time", () => {
    expect(legacyRenames({ squat: "Back Squat", "custom-1": " Cable Fly " }, AT)).toEqual([
      { exercise_id: "squat", name: "Back Squat", updated_at: AT },
      { exercise_id: "custom-1", name: "Cable Fly", updated_at: AT },
    ]);
  });

  it("drops entries that are not non-empty text, and tolerates junk values", () => {
    expect(legacyRenames({ a: "", b: "  ", c: 5, d: null, e: "Ok" }, AT)).toEqual([{ exercise_id: "e", name: "Ok", updated_at: AT }]);
    for (const junk of [undefined, null, "x", 5, ["a"]]) expect(legacyRenames(junk, AT)).toEqual([]);
  });

  it("an invalid time counts as the oldest possible change", () => {
    expect(legacyRenames({ squat: "A" }, "not a date")[0].updated_at).toBe(new Date(0).toISOString());
    expect(legacyRenames({ squat: "A" }, undefined)[0].updated_at).toBe(new Date(0).toISOString());
  });
});

describe("renameMap", () => {
  it("keeps names and leaves out resets", () => {
    expect(
      renameMap([
        { exercise_id: "squat", name: "Back Squat", updated_at: AT },
        { exercise_id: "bench", name: null, updated_at: AT },
      ]),
    ).toEqual({ squat: "Back Squat" });
  });
});

describe("isMissingTable", () => {
  it("recognises a server without the table", () => {
    expect(isMissingTable({ code: "PGRST205" })).toBe(true);
    expect(isMissingTable({ code: "42P01" })).toBe(true);
    expect(isMissingTable({}, 404)).toBe(true);
  });

  it("is false for other errors", () => {
    expect(isMissingTable({ code: "42501" }, 403)).toBe(false);
    expect(isMissingTable({ code: "PGRST204" }, 400)).toBe(false);
    expect(isMissingTable(null)).toBe(false);
    expect(isMissingTable(undefined, 500)).toBe(false);
  });
});

describe("obsoleteDeadLetters for renames", () => {
  const letter = (exercise_id: string) => ({ table: "exercise_renames" as const, op: "upsert" as const, row: { exercise_id, name: "Old", updated_at: AT } });

  it("a newer write of the same exercise makes the rename letter obsolete", () => {
    const old = letter("squat");
    const other = letter("bench");
    const gone = obsoleteDeadLetters([old, other], [{ table: "exercise_renames", op: "upsert", row: { exercise_id: "squat", name: null, updated_at: "2026-12-02T00:00:00.000Z" } }]);
    expect([...gone]).toEqual([old]);
  });

  it("does not mix renames up with other tables or with rows that lack an exercise id", () => {
    const old = letter("squat");
    expect(obsoleteDeadLetters([old], [{ table: "exercises", op: "upsert", row: { id: "squat" } }]).size).toBe(0);
    expect(obsoleteDeadLetters([{ table: "exercise_renames" as const, op: "upsert" as const, row: {} }], [{ table: "exercise_renames", op: "upsert", row: {} }]).size).toBe(0);
  });
});
