import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FoodFile } from "../types";

const file: FoodFile = { attribution: ["AFCD"], foods: [{ id: "afcd:1", name: "Rice", per100: { kcal: 130 } }] };
const ok = (body: unknown) => new Response(JSON.stringify(body));

const fetchMock = vi.fn<typeof fetch>();
let loadFoods: typeof import("../load").loadFoods;
let freshFoods: typeof import("../load").freshFoods;

beforeEach(async () => {
  vi.resetModules();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  ({ loadFoods, freshFoods } = await import("../load"));
});

afterEach(() => vi.unstubAllGlobals());

describe("loadFoods", () => {
  it("fetches /foods.json once, also for calls made while it is loading", async () => {
    fetchMock.mockResolvedValue(ok(file));
    const [a, b] = await Promise.all([loadFoods(), loadFoods()]);
    expect(a).toEqual(file);
    expect(b).toBe(a);
    expect(await loadFoods()).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/foods.json");
  });

  it.each([
    ["offline", () => Promise.reject(new TypeError("offline"))],
    ["the file is absent", () => Promise.resolve(new Response("Not found", { status: 404 }))],
    ["an error status carries a valid body", () => Promise.resolve(new Response(JSON.stringify(file), { status: 500 }))],
    ["the body is not JSON", () => Promise.resolve(new Response("<html></html>"))],
    ["the body is null", () => Promise.resolve(ok(null))],
    ["foods is missing", () => Promise.resolve(ok({ attribution: [] }))],
    ["attribution is missing", () => Promise.resolve(ok({ foods: [] }))],
  ])("gives null when %s and tries again next time", async (_, fail) => {
    fetchMock.mockImplementationOnce(fail).mockResolvedValue(ok(file));
    expect(await loadFoods()).toBeNull();
    expect(await loadFoods()).toEqual(file);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("freshFoods", () => {
  const newer: FoodFile = { ...file, foods: [...file.foods, { id: "usda:1", name: "Doughnut", per100: { kcal: 400 } }] };

  it("asks the server past the kept copy, and is used from then on", async () => {
    fetchMock.mockResolvedValueOnce(ok(file)).mockResolvedValueOnce(ok(newer));
    expect(await loadFoods()).toEqual(file);
    expect(await freshFoods()).toEqual(newer);
    expect(fetchMock).toHaveBeenLastCalledWith("/foods.json?fresh");
    expect(await loadFoods()).toEqual(newer);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the copy there was when the server cannot be reached", async () => {
    fetchMock.mockResolvedValueOnce(ok(file)).mockRejectedValueOnce(new TypeError("offline"));
    await loadFoods();
    expect(await freshFoods()).toBeNull();
    expect(await loadFoods()).toEqual(file);
  });
});
