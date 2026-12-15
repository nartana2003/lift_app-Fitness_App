import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CARDIO_IDS,
  MAX_DURATION_SEC,
  cardioSummary,
  cardioText,
  elapsedSec,
  fmtDuration,
  fmtKm,
  fmtPace,
  isCardio,
  isCardioSet,
  pace,
  parseDuration,
} from "../cardio";

describe("CARDIO_IDS", () => {
  it("is exactly the catalogue's cardio exercises", () => {
    const list = JSON.parse(readFileSync(path.resolve(__dirname, "../../public/exercises.json"), "utf8")) as { id: string; category: string }[];
    const fromCatalogue = list.filter((e) => e.category === "cardio").map((e) => e.id).sort();
    expect([...CARDIO_IDS].sort()).toEqual(fromCatalogue);
    expect(fromCatalogue).toHaveLength(14);
  });

  it("isCardio tells cardio from strength", () => {
    expect(isCardio("Recumbent_Bike")).toBe(true);
    expect(isCardio("Running_Treadmill")).toBe(true);
    expect(isCardio("Barbell_Squat")).toBe(false);
    expect(isCardio("custom-run")).toBe(false);
  });

  it("isCardio counts the user's own exercise saved as cardio, by its category", () => {
    expect(isCardio("custom-run", "cardio")).toBe(true);
    expect(isCardio("custom-run", "strength")).toBe(false);
    expect(isCardio("custom-run", null)).toBe(false);
    expect(isCardio("custom-run", undefined)).toBe(false);
  });

  it("built-ins go by id alone: a category never changes them (regression)", () => {
    expect(isCardio("Barbell_Squat", "cardio")).toBe(false);
    expect(isCardio("Recumbent_Bike", "strength")).toBe(true);
    expect(isCardio("my-custom-run", "cardio")).toBe(false);
  });
});

describe("isCardioSet", () => {
  it("is true only for a set with a time or a distance", () => {
    expect(isCardioSet({ duration_sec: 60 })).toBe(true);
    expect(isCardioSet({ distance_km: 0.5 })).toBe(true);
    expect(isCardioSet({ duration_sec: null, distance_km: null })).toBe(false);
    expect(isCardioSet({ duration_sec: 0, distance_km: 0 })).toBe(false);
    expect(isCardioSet({})).toBe(false); // strength and older cardio logged as kg x reps
  });
});

describe("pace", () => {
  it("is seconds per km for efforts of 1 km or more", () => {
    expect(pace(1800, 6)).toBe(300);
    expect(pace(300, 1)).toBe(300);
    expect(pace(240, 0.99)).toBe(0);
    expect(pace(0, 5)).toBe(0);
  });
});

describe("elapsedSec", () => {
  it("counts whole seconds from the start time and never goes below 0", () => {
    expect(elapsedSec(1_000_000, 1_000_000 + 65_900)).toBe(65);
    expect(elapsedSec(1_000_000, 999_000)).toBe(0);
  });

  it("stops at 23:59:59 for a stopwatch left running", () => {
    expect(elapsedSec(0, 3 * 86_400_000)).toBe(MAX_DURATION_SEC);
  });
});

describe("fmtDuration", () => {
  it("shows m:ss, or h:mm:ss from an hour", () => {
    expect(fmtDuration(0)).toBe("0:00");
    expect(fmtDuration(45)).toBe("0:45");
    expect(fmtDuration(1200)).toBe("20:00");
    expect(fmtDuration(3723)).toBe("1:02:03");
    expect(fmtDuration(299.6)).toBe("5:00");
  });
});

describe("parseDuration", () => {
  it("reads colon times", () => {
    expect(parseDuration("20:00")).toBe(1200);
    expect(parseDuration("1:02:03")).toBe(3723);
    expect(parseDuration(" 0:45 ")).toBe(45);
    expect(parseDuration("90:00")).toBe(5400);
  });

  it("fills digits from the right like a stopwatch keypad", () => {
    expect(parseDuration("2000")).toBe(1200);
    expect(parseDuration("130")).toBe(90);
    expect(parseDuration("45")).toBe(45);
    expect(parseDuration("90")).toBe(90);
    expect(parseDuration("10203")).toBe(3723);
  });

  it("is 0 for empty text and null for text it cannot read", () => {
    expect(parseDuration("")).toBe(0);
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("1:2:3:4")).toBeNull();
    expect(parseDuration("10:75")).toBeNull();
    expect(parseDuration("1:75:00")).toBeNull();
    expect(parseDuration("1234567")).toBeNull();
    expect(parseDuration("24:00:00")).toBeNull(); // over 23:59:59
  });
});

describe("formatting", () => {
  it("formats km and pace", () => {
    expect(fmtKm(6.2)).toBe("6.2 km");
    expect(fmtKm(10)).toBe("10 km");
    expect(fmtKm(0.755)).toBe("0.76 km");
    expect(fmtPace(330)).toBe("5:30 /km");
  });

  it("cardioText shows what was logged", () => {
    expect(cardioText({ duration_sec: 1200, distance_km: 6.2 })).toBe("20:00, 6.2 km");
    expect(cardioText({ duration_sec: 1200, distance_km: null })).toBe("20:00");
    expect(cardioText({ distance_km: 3 })).toBe("3 km");
    expect(cardioText({})).toBe("");
  });

  it("cardioSummary totals the cardio sets and ignores the rest", () => {
    expect(cardioSummary([{ duration_sec: 600, distance_km: 2 }, { duration_sec: 600, distance_km: 2.5 }])).toBe("20:00, 4.5 km");
    expect(cardioSummary([{ duration_sec: 600 }, {}])).toBe("10:00");
    expect(cardioSummary([{}, {}])).toBe("");
  });
});
