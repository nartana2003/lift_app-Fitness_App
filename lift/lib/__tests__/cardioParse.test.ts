import { describe, expect, it } from "vitest";
import catalogue from "../../data/exercises.json";
import { CARDIO_IDS, MAX_DISTANCE_KM, MAX_DURATION_SEC } from "../cardio";
import {
  addCardio,
  CARDIO_SHORTHAND,
  cardioName,
  cardioSets,
  cardioShorthand,
  clampDistanceKm,
  clampDurationSec,
  MAX_COUNT,
  parseCardioLog,
  parseCardioPhrase,
} from "../cardioParse";
import { MAX_SETS } from "../ai/parse-log";

const BY_ID = new Map((catalogue as unknown as { id: string; name: string }[]).map((e) => [e.id, e.name]));
const nameOf = (id: string) => BY_ID.get(id);
const read = (s: string) => {
  const c = parseCardioPhrase(s);
  return [c.name, c.duration_sec, c.distance_km];
};

describe("parseCardioPhrase", () => {
  it.each([
    ["bike 20 minutes 6 km", "bike", 1200, 6],
    ["Ran 5k in 25:30", "ran", 1530, 5],
    ["1 hour 15 minutes on the elliptical", "elliptical", 4500, null],
    ["elliptical 1h30", "elliptical", 5400, null],
    ["elliptical 1h 30m", "elliptical", 5400, null],
    ["walk 1.5 hrs", "walk", 5400, null],
    ["20-minute bike ride", "bike", 1200, null],
    ["skipping 90 seconds", "skipping", 90, null],
    ["skipping 2 mins 30 secs", "skipping", 150, null],
    ["walk half an hour", "walk", 1800, null],
    ["walk an hour", "walk", 3600, null],
    ["walk an hour and a half", "walk", 5400, null],
    ["run 1:02:03", "run", 3723, null],
    ["run 3 miles", "run", null, 4.83],
    ["run 2 mi", "run", null, 3.22],
    ["rower 2,000m", "rower", null, 2],
    ["rower 500 meters", "rower", null, 0.5],
    ["bike .5 km", "bike", null, 0.5],
    ["run 30 min at 10 km/h", "run", 1800, null],
    ["run 5 km at 5:30 /km", "run", null, 5],
    ["run 30 min 6 miles per hour", "run", 1800, null],
    ["bike level 8 incline 2% 300 calories 20 min", "bike", 1200, null],
    ["bike 20 min at 6:30 pm", "bike", 1200, null],
    ["bike 10 min 30s rest", "bike", 600, null],
    ["bike 30m", "bike", null, null],
    ["bike 3:00 hr", "bike", 10_800, null],
    ["run 0:45 secs", "run", 45, null],
    ["run 5,5 km", "run", null, 5.5],
    ["run 1 hour 30 and 6 km", "run", 5400, 6],
    ["run 1 hour 6 km", "run", 3600, 6],
    ["run 1 hour 30 seconds", "run", 3630, null],
    ["walk incline 30 min", "walk", 1800, null],
    ["bike resistance 20 minutes", "bike", 1200, null],
    ["bike level 8 20 min", "bike", 1200, null],
    ["rower 500m 1:00 rest", "rower", null, 0.5],
    ["bike 20 min rest 1 min", "bike", 1200, null],
    ["bike 20 min, 90 seconds rest between", "bike", 1200, null],
    ["bike 10 min 1:00 rest 5 km", "bike", 600, 5],
  ])("%s", (text, name, sec, km) => {
    expect(read(text)).toEqual([name, sec, km]);
  });

  it("reads intervals as that many sets, capped", () => {
    expect(parseCardioPhrase("bike 3x5 min")).toMatchObject({ count: 3, duration_sec: 300 });
    expect(parseCardioPhrase("rower 4 x 500 m")).toMatchObject({ count: 4, distance_km: 0.5 });
    expect(parseCardioPhrase("bike 99x1 min").count).toBe(MAX_COUNT);
    expect(parseCardioPhrase("bike 0x1 min").count).toBe(1);
    expect(MAX_COUNT).toBe(MAX_SETS);
  });

  it("keeps sets x reps as left-over numbers, not a time", () => {
    expect(parseCardioPhrase("bike 3x10")).toMatchObject({ name: "bike", numbers: true, duration_sec: null, distance_km: null, count: 1 });
  });

  it("clamps to the card's limits", () => {
    expect(parseCardioPhrase("bike 999 hours 99999 km")).toMatchObject({ duration_sec: MAX_DURATION_SEC, distance_km: MAX_DISTANCE_KM });
    expect(parseCardioPhrase("bike 0 min 0 km")).toMatchObject({ duration_sec: null, distance_km: null });
    for (const v of [undefined, "5", NaN, Infinity, -1, 0]) {
      expect(clampDurationSec(v)).toBeNull();
      expect(clampDistanceKm(v)).toBeNull();
    }
  });
});

describe("cardio names", () => {
  it("every shorthand id is a cardio exercise in the catalogue", () => {
    for (const id of Object.values(CARDIO_SHORTHAND).flat()) {
      expect(CARDIO_IDS, id).toContain(id);
      expect(BY_ID.has(id), id).toBe(true);
    }
    expect(cardioShorthand("bike")![0]).toBe("Recumbent_Bike");
    expect(cardioShorthand("bench")).toBeUndefined();
  });

  it("row is the rowing machine only with a distance, or a time and no other numbers", () => {
    const n = (s: string) => cardioName(parseCardioPhrase(s));
    expect(n("row 2 km")).toBe("rowing");
    expect(n("rowed 10 min")).toBe("rowing");
    expect(n("row 3x8 at 60")).toBe("row");
    expect(n("row 3x8 90 seconds")).toBe("row");
    expect(n("row")).toBe("row");
  });

  it("adds values given apart, and makes one empty set when there are none", () => {
    expect(addCardio({ count: 1, duration_sec: 60, distance_km: null }, { count: 1, duration_sec: null, distance_km: 2 })).toEqual({ count: 1, duration_sec: 60, distance_km: 2 });
    expect(cardioSets({ count: 3, duration_sec: null, distance_km: null })).toEqual([{ reps: 0, weight_kg: null, duration_sec: null, distance_km: null }]);
    expect(cardioSets({ count: 2, duration_sec: 60, distance_km: null })).toHaveLength(2);
  });
});

describe("parseCardioLog (no AI key)", () => {
  it("reads bike 20 minutes 6 km", () => {
    expect(parseCardioLog("bike 20 minutes 6 km", nameOf)).toEqual([
      {
        name: "bike",
        exercise_id: "Recumbent_Bike",
        confidence: "high",
        alternates: ["Bicycling_Stationary", "Bicycling"],
        sets: [{ reps: 0, weight_kg: null, duration_sec: 1200, distance_km: 6 }],
      },
    ]);
  });

  it("reads several exercises, catalogue names and values given apart", () => {
    const items = parseCardioLog("bike, distance 6 km, then trail running walking 10 min. row 2 km", nameOf)!;
    expect(items.map((i) => [i.exercise_id, i.sets[0].duration_sec, i.sets[0].distance_km])).toEqual([
      ["Recumbent_Bike", null, 6],
      ["Trail_Running_Walking", 600, null],
      ["Rowing_Stationary", null, 2],
    ]);
  });

  it("gives up on anything that is not cardio, with or without numbers", () => {
    expect(parseCardioLog("bike 20 min, felt good", nameOf)).toBeNull();
    expect(parseCardioLog("did, bike 20 min", nameOf)).toHaveLength(1);
    expect(parseCardioLog("bike 20 min\n3x10", nameOf)).toBeNull();
    expect(parseCardioLog("bike 20 min, bench 3x8", nameOf)).toBeNull();
    expect(parseCardioLog("bench 3x8 at 60", nameOf)).toBeNull();
    expect(parseCardioLog("row 60x8", nameOf)).toBeNull();
    expect(parseCardioLog("20 minutes", nameOf)).toBeNull();
    expect(parseCardioLog("felt good", nameOf)).toBeNull();
    expect(parseCardioLog("bike 20 min", () => undefined)).toBeNull();
  });
});
