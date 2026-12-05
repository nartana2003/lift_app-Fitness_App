import { describe, expect, it } from "vitest";
import { chartSummary } from "../progress";

const data = [
  { label: "1 Oct - 7 Oct", value: 100 },
  { label: "8 Oct - 14 Oct", value: 0 },
  { label: "15 Oct - 21 Oct", value: 250 },
];

describe("chartSummary", () => {
  it("is the last point (the current week) when no point is picked", () => {
    expect(chartSummary(data, null)).toEqual({ index: 2, label: "15 Oct - 21 Oct", value: 250 });
  });

  it("never shows the total for the range", () => {
    expect(chartSummary(data, null).value).not.toBe(350);
  });

  it("is the picked point's week and value", () => {
    expect(chartSummary(data, 0)).toEqual({ index: 0, label: "1 Oct - 7 Oct", value: 100 });
    expect(chartSummary(data, 1)).toEqual({ index: 1, label: "8 Oct - 14 Oct", value: 0 });
    expect(chartSummary(data, 2)).toEqual({ index: 2, label: "15 Oct - 21 Oct", value: 250 });
  });

  it("falls back to the last point for an index that is not a point", () => {
    const last = { index: 2, label: "15 Oct - 21 Oct", value: 250 };
    expect(chartSummary(data, 3)).toEqual(last);
    expect(chartSummary(data, -1)).toEqual(last);
    expect(chartSummary(data, 1.5)).toEqual(last);
    expect(chartSummary(data, Number.NaN)).toEqual(last);
  });

  it("uses the only point when there is one", () => {
    expect(chartSummary([{ label: "a", value: 5 }], null)).toEqual({ index: 0, label: "a", value: 5 });
  });

  it("is zero with no label and no index with no data", () => {
    expect(chartSummary([], null)).toEqual({ index: -1, label: null, value: 0 });
    expect(chartSummary([], 0)).toEqual({ index: -1, label: null, value: 0 });
  });
});
