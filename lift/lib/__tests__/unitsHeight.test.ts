import { describe, expect, it } from "vitest";
import { cmToFtIn, ftInToCm } from "../units";

describe("height conversion", () => {
  it("converts cm to feet and inches", () => {
    expect(cmToFtIn(180)).toEqual({ ft: 5, inches: 10.9 });
    expect(cmToFtIn(152.4)).toEqual({ ft: 5, inches: 0 });
    expect(cmToFtIn(175.26)).toEqual({ ft: 5, inches: 9 });
  });

  it("rounds up to the next foot when the inches round to 12", () => {
    expect(cmToFtIn(182.85)).toEqual({ ft: 6, inches: 0 });
  });

  it("converts feet and inches to cm, rounded to 1 decimal", () => {
    expect(ftInToCm(6, 0)).toBe(182.9);
    expect(ftInToCm(5, 9)).toBe(175.3);
    expect(ftInToCm(5, 10.9)).toBe(180.1);
  });

  it("round-trips within a tenth of an inch", () => {
    for (const cm of [150, 165.5, 172, 180, 193.7]) {
      const { ft, inches } = cmToFtIn(cm);
      expect(Math.abs(ftInToCm(ft, inches) - cm)).toBeLessThan(0.15);
    }
  });
});
