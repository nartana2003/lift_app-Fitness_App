import { describe, expect, it } from "vitest";
import { bmiDotPercent } from "../bmiScale";

describe("bmiDotPercent", () => {
  it("places the dot linearly between 15 and 35", () => {
    expect(bmiDotPercent(25)).toBe(50);
    expect(bmiDotPercent(20)).toBe(25);
    expect(bmiDotPercent(15)).toBe(0);
    expect(bmiDotPercent(35)).toBe(100);
  });
  it("clamps values off the scale to the bar ends", () => {
    expect(bmiDotPercent(10)).toBe(0);
    expect(bmiDotPercent(60)).toBe(100);
  });
  it("returns null when there is no BMI", () => {
    expect(bmiDotPercent(0)).toBeNull();
    expect(bmiDotPercent(-3)).toBeNull();
    expect(bmiDotPercent(NaN)).toBeNull();
    expect(bmiDotPercent(Infinity)).toBeNull();
  });
});
