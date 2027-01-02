import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/food/barcode/route";

const call = (code?: string) => GET(new Request(`http://localhost/api/food/barcode${code === undefined ? "" : `?code=${encodeURIComponent(code)}`}`));
const offAnswer = { status: 1, product: { product_name: "Muesli bar", brands: "Sample Co", serving_quantity: 35, nutriments: { "energy-kcal_100g": 451, proteins_100g: 11 } } };

afterEach(() => vi.unstubAllGlobals());

describe("GET /api/food/barcode", () => {
  it("answers 400 for a missing or invalid code, without asking Open Food Facts", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const code of [undefined, "", "abc", "4006381333932", "../../etc"]) {
      const res = await call(code);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_code" });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns the product and names the app to Open Food Facts, with no personal details", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify(offAnswer)));
    vi.stubGlobal("fetch", fetchSpy);
    const res = await call("4006381333931");
    expect(res.status).toBe(200);
    expect((await res.json()).product).toMatchObject({ id: "off:4006381333931", name: "Muesli bar", serving: 35 });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toContain("/api/v2/product/4006381333931.json");
    expect(url).toContain("serving_size,serving_quantity");
    expect(init.headers["User-Agent"]).toMatch(/^Lift\//);
    expect(init.headers["User-Agent"]).not.toContain("@");
  });

  it("answers 404 for an unknown product and for one with no calories", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 404 })));
    expect((await call("4006381333931")).status).toBe(404);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 1, product: { product_name: "Mystery", nutriments: {} } }))));
    const res = await call("4006381333931");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("passes on a rate limit as 429 and any other failure as 502", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 429 })));
    const busy = await call("4006381333931");
    expect(busy.status).toBe(429);
    expect(await busy.json()).toEqual({ error: "busy" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 500 })));
    expect((await call("4006381333931")).status).toBe(502);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect((await call("4006381333931")).status).toBe(502);
  });
});
