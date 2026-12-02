import { describe, expect, it } from "vitest";
import { plannedDayFromRemote, splitPlannedDays, toRemoteRow } from "../remote";

const UID = "11111111-1111-4111-8111-111111111111";
const base = { id: "d1", date: "2026-10-14", routine_id: null, status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: "2026-10-01T00:00:00.000Z" };

describe("planned_days.reminder_time on the wire", () => {
  it("sends the time when set", () => {
    expect(toRemoteRow("planned_days", { ...base, reminder_time: "06:00" }, UID)).toMatchObject({ reminder_time: "06:00", was_marked: false });
  });

  it("leaves the column out for a row that never had a time, so a database without migration 0005 still accepts it", () => {
    expect("reminder_time" in toRemoteRow("planned_days", { ...base }, UID)).toBe(false);
    expect("reminder_time" in toRemoteRow("planned_days", { ...base, reminder_time: undefined }, UID)).toBe(false);
  });

  it("sends an explicit null when the app cleared the time, so the server copy is cleared too", () => {
    const row = toRemoteRow("planned_days", { ...base, reminder_time: null }, UID);
    expect("reminder_time" in row).toBe(true);
    expect(row.reminder_time).toBeNull();
  });

  it("never sends a malformed time", () => {
    for (const bad of ["25:00", "6:00", "", 600]) expect("reminder_time" in toRemoteRow("planned_days", { ...base, reminder_time: bad }, UID)).toBe(false);
  });

  it("other tables are untouched", () => {
    expect("reminder_time" in toRemoteRow("routines", { id: "r1", name: "x" }, UID)).toBe(false);
  });

  it("reads a Postgres time (HH:MM:SS) back as HH:MM", () => {
    expect(plannedDayFromRemote({ ...base, reminder_time: "06:00:00" })?.reminder_time).toBe("06:00");
    expect(plannedDayFromRemote({ ...base, reminder_time: "17:30" })?.reminder_time).toBe("17:30");
  });

  it("leaves the field out when null, missing or invalid", () => {
    for (const bad of [null, undefined, "", "99:99:00", "noon", 5]) {
      const row = plannedDayFromRemote({ ...base, reminder_time: bad })!;
      expect("reminder_time" in row).toBe(false);
    }
    expect("reminder_time" in plannedDayFromRemote(base)!).toBe(false);
  });
});

describe("two devices mark the same date", () => {
  const day = (id: string, o: Record<string, unknown> = {}) => ({ ...base, id, created_at: `2026-10-0${id.length}T00:00:00.000Z`, ...o }) as never;
  const keepOf = (rows: unknown[]) => splitPlannedDays(rows as never[]);

  it("the winner takes the loser's reminder time when it has none", () => {
    const { keep, relinked } = keepOf([day("a", { created_at: "2026-10-01T00:00:00.000Z", reminder_time: "06:00" }), day("b", { created_at: "2026-10-02T00:00:00.000Z" })]);
    expect(keep).toHaveLength(1);
    expect(keep[0]).toMatchObject({ id: "b", reminder_time: "06:00" });
    expect(relinked.map((r) => r.id)).toEqual(["b"]);
  });

  it("the winner keeps its own time over the loser's", () => {
    const { keep } = keepOf([day("a", { created_at: "2026-10-01T00:00:00.000Z", reminder_time: "06:00" }), day("b", { created_at: "2026-10-02T00:00:00.000Z", reminder_time: "17:00" })]);
    expect(keep[0]).toMatchObject({ id: "b", reminder_time: "17:00" });
  });

  it("carries both the workout link and the time", () => {
    const { keep } = keepOf([day("a", { created_at: "2026-10-01T00:00:00.000Z", reminder_time: "06:00", workout_id: "w1" }), day("b", { created_at: "2026-10-02T00:00:00.000Z" })]);
    expect(keep[0]).toMatchObject({ id: "b", reminder_time: "06:00", workout_id: "w1" });
  });

  it("nothing to carry changes nothing", () => {
    const { relinked } = keepOf([day("a", { created_at: "2026-10-01T00:00:00.000Z" }), day("b", { created_at: "2026-10-02T00:00:00.000Z" })]);
    expect(relinked).toEqual([]);
  });
});
