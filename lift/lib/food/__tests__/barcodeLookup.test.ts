// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Product } from "../barcode";
import { lookupBarcode } from "../barcodeLookup";

const product = (code: string): Product => ({ id: `off:${code}`, name: "Muesli bar", brand: "", per100: { kcal: 451 }, serving: 35, listsVitamins: false });
const answer = (code: string) => new Response(JSON.stringify({ product: product(code) }));

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("lookupBarcode", () => {
  it("rejects a code that is not a barcode without asking the server", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await lookupBarcode("12345")).toEqual({ ok: false, reason: "invalid" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("asks the server once, then answers from the copy on the phone", async () => {
    const fetchSpy = vi.fn().mockImplementation(async () => answer("4006381333931"));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await lookupBarcode("4006 3813 33931")).toEqual({ ok: true, product: product("4006381333931") });
    expect(fetchSpy).toHaveBeenCalledWith("/api/food/barcode?code=4006381333931");
    // Offline now: the kept copy still answers.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect((await lookupBarcode("4006381333931")).ok).toBe(true);
  });

  it.each([null, 100])("asks again for a kept product with a serving of %s, and keeps the copy when that fails", async (serving) => {
    const bare = { ...product("4006381333931"), serving };
    localStorage.setItem("lift:barcodes", JSON.stringify({ "4006381333931": bare }));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await lookupBarcode("4006381333931")).toEqual({ ok: true, product: bare });
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => answer("4006381333931")));
    expect(await lookupBarcode("4006381333931")).toEqual({ ok: true, product: product("4006381333931") });
    const again = vi.fn();
    vi.stubGlobal("fetch", again);
    expect((await lookupBarcode("4006381333931")).ok).toBe(true);
    expect(again).not.toHaveBeenCalled();
  });

  it("maps the server's answers to a reason", async () => {
    for (const [status, reason] of [[404, "not_found"], [429, "busy"], [502, "unavailable"]] as const) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status })));
      expect(await lookupBarcode("4006381333931")).toEqual({ ok: false, reason });
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await lookupBarcode("4006381333931")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("does not trust an answer for another product or one with no product", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer("96385074")));
    expect(await lookupBarcode("4006381333931")).toEqual({ ok: false, reason: "unavailable" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    expect(await lookupBarcode("4006381333931")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("keeps only the 200 newest products and survives broken or blocked storage", async () => {
    localStorage.setItem("lift:barcodes", JSON.stringify(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, product("x")]))));
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => answer("4006381333931")));
    await lookupBarcode("4006381333931");
    const kept = JSON.parse(localStorage.getItem("lift:barcodes")!);
    expect(Object.keys(kept)).toHaveLength(200);
    expect(kept.k0).toBeUndefined();
    expect(kept["4006381333931"]).toBeDefined();

    localStorage.setItem("lift:barcodes", "not json");
    expect((await lookupBarcode("4006381333931")).ok).toBe(true);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    localStorage.removeItem("lift:barcodes");
    expect((await lookupBarcode("4006381333931")).ok).toBe(true);
    setItem.mockRestore();
  });
});
