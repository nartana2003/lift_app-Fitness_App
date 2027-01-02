// @vitest-environment jsdom
// Logging by barcode: the camera, a photo or a typed number, the product sheet and Log it.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FoodDay } from "@/components/food/FoodDay";
import type { Product } from "@/lib/food/barcode";
import type { FoodFile } from "@/lib/food/types";
import { db } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";

const FILE: FoodFile = { attribution: [], foods: [] };
vi.mock("@/lib/food/load", () => ({ loadFoods: async () => FILE }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: false }));
vi.mock("@/lib/profile", () => ({
  loadProfileStatus: async () => ({ profile: { name: "", email: "", phone: "", gender: "", birth_date: "" }, reliable: true }),
  saveProfile: vi.fn(),
  emptyProfile: () => ({ name: "", email: "", phone: "", gender: "", birth_date: "" }),
}));
const scan = vi.hoisted(() => ({ readCode: vi.fn() }));
vi.mock("@/lib/food/scan", () => scan);

const today = dayKey(new Date());
const CODE = "4006381333931";
const bar: Product = {
  id: `off:${CODE}`,
  name: "Muesli bar, oats and nuts",
  brand: "Sample Co",
  per100: { kcal: 451, protein: 11.4, carbs: 54.3, fat: 20 },
  serving: 35,
  listsVitamins: false,
};
const serve = (status: number, body: unknown = {}) => vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }));

const stop = vi.fn();
const getUserMedia = vi.fn();

beforeEach(async () => {
  localStorage.clear();
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: "food:setup_closed", value: true });
  scan.readCode.mockReset().mockResolvedValue(undefined);
  stop.mockReset();
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop }] });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 4 });
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", serve(200, { product: bar }));
});
afterEach(() => vi.unstubAllGlobals());

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const open = async () => {
  render(<FoodDay />);
  fireEvent.click(await screen.findByRole("button", { name: "Log food" }));
  click("Barcode");
  return screen.findByRole("dialog", { name: "Barcode" });
};
const lookUp = (code = CODE) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Barcode number" }), { target: { value: code } });
  click("Look up");
};
const meals = async () => (await db.meals.toArray()).filter((m) => !m.deleted_at);

describe("Barcode", () => {
  it("looks up a typed number and logs one serving", async () => {
    await open();
    lookUp();
    await screen.findByRole("heading", { name: bar.name });
    expect(screen.getByText("Sample Co, 1 serving is 35 g")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("35");
    // 451 kcal per 100 g, 35 g.
    expect(screen.getByText("158 kcal")).toBeInTheDocument();
    expect(screen.queryByText("These numbers look wrong")).toBeNull();
    expect(screen.getByText("This label does not list vitamins or minerals, so they will not count for this one.")).toBeInTheDocument();
    expect(screen.getByText(/Open Food Facts/)).toBeInTheDocument();
    click("Log it");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Barcode" })).toBeNull());
    const [meal] = await meals();
    expect(meal).toMatchObject({ date: today, name: bar.name, source: "barcode", serves: 1 });
    expect(meal.ingredients).toMatchObject([{ food_id: bar.id, name: bar.name, grams: 35, per100: bar.per100 }]);
    expect(await screen.findByRole("button", { name: new RegExp(bar.name) })).toBeInTheDocument();
  });

  it("shows a serving under 10 g with its decimal, and steps by it", async () => {
    vi.stubGlobal("fetch", serve(200, { product: { ...bar, serving: 7.6 } }));
    await open();
    lookUp();
    expect(await screen.findByText("Sample Co, 1 serving is 7.6 g")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("7.6");
    click("More");
    expect(screen.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("15.2");
  });

  it("warns when the numbers cannot be right, and still lets the user log it", async () => {
    vi.stubGlobal("fetch", serve(200, { product: { ...bar, per100: { kcal: 2500, protein: 300, carbs: 0, fat: 0 } } }));
    await open();
    lookUp();
    expect(await screen.findByText("These numbers look wrong")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("2,500 kcal per 100 g");
    expect(screen.getByRole("button", { name: "Log it" })).toBeEnabled();
  });

  it("logs the amount the user chose, with the stepper or typed", async () => {
    await open();
    lookUp();
    await screen.findByRole("heading", { name: bar.name });
    click("More");
    expect(screen.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("45");
    fireEvent.change(screen.getByRole("textbox", { name: "Amount in grams" }), { target: { value: "70" } });
    expect(screen.getByText("316 kcal")).toBeInTheDocument();
    click("Log it");
    await waitFor(async () => expect((await meals())[0]?.ingredients[0].grams).toBe(70));
  });

  it("starts at 100 g when the label has no serving, and will not log a bad amount", async () => {
    vi.stubGlobal("fetch", serve(200, { product: { ...bar, serving: null } }));
    await open();
    lookUp();
    await screen.findByRole("heading", { name: bar.name });
    expect(screen.getByText("Sample Co, no serving size listed, check the pack")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("100");
    fireEvent.change(screen.getByRole("textbox", { name: "Amount in grams" }), { target: { value: "0" } });
    expect(screen.getByRole("button", { name: "Log it" })).toBeDisabled();
    click("Less");
    expect(screen.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("1");
    expect(screen.getByRole("button", { name: "Log it" })).toBeEnabled();
  });

  it("starts a rescan with no serving listed at the amount logged last time", async () => {
    vi.stubGlobal("fetch", serve(200, { product: { ...bar, serving: null } }));
    await open();
    lookUp();
    await screen.findByRole("heading", { name: bar.name });
    fireEvent.change(screen.getByRole("textbox", { name: "Amount in grams" }), { target: { value: "7.6" } });
    click("Log it");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Barcode" })).toBeNull());
    await screen.findByRole("button", { name: new RegExp(bar.name) });
    click("Log food");
    click("Barcode");
    await screen.findByRole("dialog", { name: "Barcode" });
    lookUp();
    await screen.findByRole("heading", { name: bar.name });
    expect(screen.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("7.6");
    // 451 kcal per 100 g, 7.6 g.
    expect(within(screen.getByRole("dialog", { name: "Barcode" })).getByText("34 kcal")).toBeInTheDocument();
  });

  it("says why a number gave no product", async () => {
    await open();
    lookUp("12345");
    expect(await screen.findByText("That is not a barcode number. Check the digits on the pack.")).toBeInTheDocument();
    for (const [status, text] of [
      [404, /No product with that barcode/],
      [429, /barcode database is busy/],
      [502, /Could not reach the barcode database/],
    ] as const) {
      vi.stubGlobal("fetch", serve(status));
      localStorage.clear();
      lookUp();
      expect(await screen.findByText(text)).toBeInTheDocument();
    }
    expect(screen.getByRole("dialog", { name: "Barcode" })).toBeInTheDocument();
  });

  it("scans with the camera, then stops the camera", async () => {
    scan.readCode.mockResolvedValueOnce(undefined).mockResolvedValue(CODE);
    await open();
    expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: "environment" }, audio: false });
    await screen.findByRole("heading", { name: bar.name }, { timeout: 3000 });
    expect(fetch).toHaveBeenCalledWith(`/api/food/barcode?code=${CODE}`);
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });

  it("falls back to typing when the camera or the scanner is not available", async () => {
    getUserMedia.mockRejectedValue(new Error("denied"));
    await open();
    expect(await screen.findByText("The camera is not available. Type the number or use a photo.")).toBeInTheDocument();
    click("Back");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Barcode" })).toBeNull());
  });

  it("says so when the scanner cannot load", async () => {
    scan.readCode.mockRejectedValue(new Error("wasm"));
    await open();
    expect(await screen.findByText("Scanning is not available here. Type the number or use a photo.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Barcode number" })).toBeInTheDocument();
  });

  it("reads the number from a photo", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({}));
    scan.readCode.mockResolvedValue(CODE);
    getUserMedia.mockRejectedValue(new Error("denied"));
    const dialog = await open();
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["x"], "bar.jpg", { type: "image/jpeg" })] } });
    await screen.findByRole("heading", { name: bar.name });
  });

  it("says when a photo has no barcode or cannot be read", async () => {
    getUserMedia.mockRejectedValue(new Error("denied"));
    const dialog = await open();
    const input = () => dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["x"], "bar.jpg", { type: "image/jpeg" });
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({}));
    fireEvent.change(input(), { target: { files: [file] } });
    expect(await screen.findByText(/No barcode found in that photo/)).toBeInTheDocument();
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("bad")));
    fireEvent.change(input(), { target: { files: [file] } });
    expect(await screen.findByText("Could not read that photo. Type the number instead.")).toBeInTheDocument();
  });

  it("opens the photo flow from a wrong product", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (url: string) => (String(url).startsWith("/api/food/barcode") ? new Response(JSON.stringify({ product: bar })) : new Response("{}", { status: 503 }))));
    await open();
    lookUp();
    const sheet = (await screen.findByRole("heading", { name: bar.name })).closest("[role=dialog]") as HTMLElement;
    const input = within(sheet).getByText("Wrong product? Take a photo").querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(["x"], "meal.jpg", { type: "image/jpeg" })] } });
    });
    expect(await screen.findByRole("dialog", { name: "Photo" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Barcode" })).toBeNull();
    expect(await meals()).toEqual([]);
  });

  it("goes back from a product to scanning without logging", async () => {
    await open();
    lookUp();
    await screen.findByRole("heading", { name: bar.name });
    click("Back");
    expect(await screen.findByRole("textbox", { name: "Barcode number" })).toBeInTheDocument();
    expect(await meals()).toEqual([]);
  });
});
