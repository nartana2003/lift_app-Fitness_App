import { describe, expect, it } from "vitest";
import { applySet, bestsFromHistory, cardioSetPrs, emptyBests, prLabel, prsForNewSets, type SetLike } from "../prs";
import { recordGainsBySet, recordsBySet, recordsByWorkout, type FeedWorkout } from "../homeFeed";

/** A cardio set: time in seconds, distance in km. */
const c = (duration_sec: number | null, distance_km: number | null = null, is_warmup = false): SetLike => ({
  reps: 0,
  weight: 0,
  duration_sec,
  distance_km,
  is_warmup,
});
const s = (reps: number, weight: number): SetLike => ({ reps, weight });

describe("bestsFromHistory with cardio sets", () => {
  it("keeps the longest time, longest distance and fastest pace (1 km or more)", () => {
    const b = bestsFromHistory([[c(1200, 4)], [c(1800, 5), c(240, 0.9)], [c(null, 6)]]);
    expect(b.duration).toBe(1800);
    expect(b.distance).toBe(6);
    expect(b.pace).toBe(300); // 1200 s / 4 km; the 0.9 km effort does not count
  });

  it("ignores warm-ups and leaves the strength bests alone", () => {
    const b = bestsFromHistory([[c(3000, 10, true), c(600, 2)]]);
    expect(b).toEqual({ weight: 0, e1rm: 0, volume: 0, repsAtWeight: {}, duration: 600, distance: 2, pace: 300 });
  });

  it("strength-only history has no cardio fields (shape unchanged)", () => {
    expect(bestsFromHistory([[s(10, 60)]])).toEqual({ weight: 60, e1rm: 80, volume: 600, repsAtWeight: { "60": 10 } });
  });

  it("older cardio logged as kg x reps still counts as strength", () => {
    const b = bestsFromHistory([[s(20, 0)]]);
    expect(b.repsAtWeight).toEqual({ "0": 20 });
    expect(b.duration).toBeUndefined();
  });
});

describe("cardioSetPrs", () => {
  const hist = bestsFromHistory([[c(1200, 4)]]); // 20:00, 4 km, 5:00 /km

  it("gives longest time, longest distance and best pace over an earlier workout", () => {
    expect(cardioSetPrs(c(1500, 5.5), hist)).toEqual(["duration", "distance", "pace"]);
    expect(cardioSetPrs(c(1300, 4), hist)).toEqual(["duration"]);
    expect(cardioSetPrs(c(1100, 4), hist)).toEqual(["pace"]);
    expect(cardioSetPrs(c(1200, 4), hist)).toEqual([]); // equal is not a record
  });

  it("sets no record on the first session (no baseline)", () => {
    expect(cardioSetPrs(c(3600, 10), emptyBests())).toEqual([]);
  });

  it("needs a baseline of the same kind: time-only history gives no distance or pace record", () => {
    const timeOnly = bestsFromHistory([[c(1200)]]);
    expect(cardioSetPrs(c(1300, 5), timeOnly)).toEqual(["duration"]);
  });

  it("pace needs an effort of at least 1 km", () => {
    expect(cardioSetPrs(c(100, 0.5), hist)).toEqual([]);
  });

  it("a warm-up or an empty set sets nothing", () => {
    expect(cardioSetPrs(c(5000, 20, true), hist)).toEqual([]);
    expect(cardioSetPrs(c(null, null), hist)).toEqual([]);
  });

  it("compares with this session's sets but takes the baseline from earlier workouts", () => {
    const session = applySet(hist, c(1500, 5));
    expect(cardioSetPrs(c(1400, 4.5), session, hist)).toEqual([]);
    expect(cardioSetPrs(c(1600, 4.5), session, hist)).toEqual(["duration"]);
    // First session: earlier sets of the same session are no baseline.
    const first = applySet(emptyBests(), c(600, 2));
    expect(cardioSetPrs(c(900, 3), first, emptyBests())).toEqual([]);
  });
});

describe("prsForNewSets with cardio", () => {
  it("scores cardio sets in order and strength sets as before", () => {
    const hist = bestsFromHistory([[c(1200, 4)], [s(10, 60)]]);
    expect(prsForNewSets([c(1300, 4), c(1250, 4.2), s(10, 62.5)], hist, true)).toEqual([
      ["duration"],
      ["distance", "pace"], // 4.2 km in 20:50 is 4:58 /km
      ["weight", "e1rm", "volume"],
    ]);
  });

  it("gives no cardio record without a cardio baseline, whatever hadHistory says", () => {
    expect(prsForNewSets([c(1300, 4)], bestsFromHistory([[s(10, 60)]]), true)).toEqual([[]]);
  });
});

describe("prLabel", () => {
  it("labels strength and cardio records", () => {
    expect(prLabel("weight")).toBe("Heaviest weight");
    expect(prLabel("duration")).toBe("Longest time");
    expect(prLabel("distance")).toBe("Longest distance");
    expect(prLabel("pace")).toBe("Best pace");
  });
});

describe("history records for cardio", () => {
  const BIKE = "Recumbent_Bike";
  const w = (id: string, day: number, sets: SetLike[]): FeedWorkout & { exercises: { id: string; exercise_id: string; sets: SetLike[] }[] } => ({
    id,
    started_at: `2026-11-${String(day).padStart(2, "0")}T09:00:00.000Z`,
    exercises: [{ id: `${id}-we`, exercise_id: BIKE, sets }],
  });

  it("the first session is the baseline, later ones earn records", () => {
    const list = [w("w2", 3, [c(1500, 5.5)]), w("w1", 1, [c(1200, 4)])];
    const counts = recordsByWorkout(list);
    expect(counts.get("w1")).toBe(0);
    expect(counts.get("w2")).toBe(3);
    expect(recordsBySet(list).get("w2-we")).toEqual([["duration", "distance", "pace"]]);
  });

  it("gains: seconds longer, km farther, seconds per km faster", () => {
    const gains = recordGainsBySet([w("w1", 1, [c(1200, 4)]), w("w2", 3, [c(1500, 6)])]).get("w2-we");
    expect(gains).toEqual([
      [
        { type: "duration", by: 300 },
        { type: "distance", by: 2 },
        { type: "pace", by: 50 },
      ],
    ]);
  });

  it("older cardio logged as kg x reps keeps its strength records", () => {
    const list = [w("w1", 1, [s(20, 10)]), w("w2", 3, [s(25, 10)])];
    // 20 and 25 reps both count as 12 for the estimated 1RM (capped), so no e1RM record.
    expect(recordsBySet(list).get("w2-we")).toEqual([["reps", "volume"]]);
  });
});
