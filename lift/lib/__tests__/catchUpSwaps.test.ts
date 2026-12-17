// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOpenDays, saveOpenDays, addParts, applySwaps, loadSwaps, saveSwap, swapKey } from "../catchUpSwaps";

const WEEK = "2026-10-12";
const SAT = "2026-10-17";
const add = (exercise_id: string, sets = 3, date = SAT) => ({ exercise_id, date, sets, muscle: "Biceps", reason: "Brings Biceps to target", in_routine: false });

beforeEach(() => localStorage.clear());

describe("catch-up swaps storage", () => {
  it("remembers a pick for the week and nothing for another week", () => {
    saveSwap(WEEK, SAT, "curl", "hammer-curl");
    expect(loadSwaps(WEEK)).toEqual({ [swapKey(SAT, "curl")]: "hammer-curl" });
    expect(loadSwaps("2026-10-19")).toEqual({});
  });

  it("picking the original back removes the swap", () => {
    saveSwap(WEEK, SAT, "curl", "hammer-curl");
    saveSwap(WEEK, SAT, "curl", "curl");
    expect(loadSwaps(WEEK)).toEqual({});
  });

  it("a second pick for the same suggestion replaces the first", () => {
    saveSwap(WEEK, SAT, "curl", "hammer-curl");
    saveSwap(WEEK, SAT, "curl", "preacher");
    expect(loadSwaps(WEEK)).toEqual({ [swapKey(SAT, "curl")]: "preacher" });
  });

  it("survives broken storage", () => {
    localStorage.setItem("lift.catchUpSwaps", "{not json");
    expect(loadSwaps(WEEK)).toEqual({});
  });
});

describe("applySwaps", () => {
  it("replaces the exercise but keeps its muscle and sets, and remembers the original", () => {
    const out = applySwaps([add("curl", 3)], { [swapKey(SAT, "curl")]: "hammer-curl" });
    expect(out).toEqual([{ ...add("hammer-curl", 3), orig: "curl", reason: "Your pick for Biceps", parts: [{ key: `${SAT}|hammer-curl|curl`, sets: 3 }] }]);
  });

  it("leaves other items and other days alone", () => {
    const list = [add("curl"), add("dip"), add("curl", 3, "2026-10-18")];
    const out = applySwaps(list, { [swapKey(SAT, "curl")]: "hammer-curl" });
    expect(out.map((a) => `${a.date}|${a.exercise_id}`)).toEqual([`${SAT}|hammer-curl`, `${SAT}|dip`, "2026-10-18|curl"]);
  });

  it("merges into an exercise already on that day instead of listing it twice", () => {
    const out = applySwaps([add("dip", 3), add("curl", 3)], { [swapKey(SAT, "curl")]: "dip" });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ exercise_id: "dip", sets: 6 });
  });

  it("merges when the pick is listed later on the same day", () => {
    const out = applySwaps([add("curl", 3), add("dip", 3)], { [swapKey(SAT, "curl")]: "dip" });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ exercise_id: "dip", sets: 6 });
  });

  it("keeps each share of a merged entry apart, the exercise's own first, in either order", () => {
    const parts = [{ key: `${SAT}|dip`, sets: 3 }, { key: `${SAT}|dip|curl`, sets: 2 }];
    const swaps = { [swapKey(SAT, "curl")]: "dip" };
    expect(addParts(applySwaps([add("dip", 3), add("curl", 2)], swaps)[0])).toEqual(parts);
    expect(addParts(applySwaps([add("curl", 2), add("dip", 3)], swaps)[0])).toEqual(parts);
  });

  it("trims what joins an exercise to the set cap, never the exercise's own share", () => {
    const swaps = { [swapKey(SAT, "curl")]: "dip", [swapKey(SAT, "row")]: "dip" };
    const [out] = applySwaps([add("curl", 4), add("row", 3), add("dip", 4)], swaps);
    expect(out.sets).toBe(6);
    expect(addParts(out)).toEqual([{ key: `${SAT}|dip`, sets: 4 }, { key: `${SAT}|dip|curl`, sets: 2 }]);
  });

  it("an entry with no swap is one part under its own key", () => {
    expect(addParts(add("curl", 3))).toEqual([{ key: `${SAT}|curl`, sets: 3 }]);
  });

  it("changes nothing without swaps", () => {
    const list = [add("curl")];
    expect(applySwaps(list, {})).toEqual(list);
  });
});

describe("scroll memory", () => {
  it("restores the remembered position once, then forgets it", async () => {
    const { rememberScroll, restoreScroll } = await import("../catchUpSwaps");
    const store = new Map<string, string>();
    const to = vi.fn();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    vi.stubGlobal("window", { scrollY: 640, scrollTo: to });
    rememberScroll();
    restoreScroll();
    expect(to).toHaveBeenCalledWith(0, 640);
    to.mockClear();
    restoreScroll();
    expect(to).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("open days", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("remembers the open days, and starts closed with nothing, junk or no storage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    expect(loadOpenDays()).toEqual([]);
    saveOpenDays(["2026-10-14"]);
    expect(loadOpenDays()).toEqual(["2026-10-14"]);
    store.set("lift.catchUpOpen", "{}");
    expect(loadOpenDays()).toEqual([]);
    store.set("lift.catchUpOpen", "not json");
    expect(loadOpenDays()).toEqual([]);
    vi.stubGlobal("sessionStorage", undefined);
    expect(() => saveOpenDays(["2026-10-14"])).not.toThrow();
    expect(loadOpenDays()).toEqual([]);
  });
});
