// @vitest-environment jsdom
// QA for calorie tracker step 2b: double taps, late settings, bad input on the screens.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { FoodDay } from "@/components/food/FoodDay";
import { saveFoodSettings, saveMeal } from "@/lib/food/log";
import type { FoodFile } from "@/lib/food/types";
import { db, FOOD_SETTINGS_ID } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";

const FILE: FoodFile = {
  attribution: [],
  foods: [{ id: "afcd:tofu", name: "Tofu, firm", per100: { kcal: 144, protein: 15, carbs: 2, fat: 8 } }],
};
vi.mock("@/lib/food/load", () => ({ loadFoods: async () => FILE }));
const cloud = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/supabase/configured", () => ({
  get supabaseConfigured() {
    return cloud.on;
  },
}));
const profile = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/profile", () => ({
  loadProfileStatus: profile.load,
  saveProfile: profile.save,
  emptyProfile: () => ({ name: "", email: "", phone: "", gender: "", birth_date: "" }),
}));

const today = dayKey(new Date());
const known = { name: "Sam", email: "", phone: "", gender: "male", birth_date: "1996-01-01" };

beforeEach(async () => {
  cloud.on = false;
  await Promise.all(db.tables.map((t) => t.clear()));
  profile.load.mockReset().mockResolvedValue({ profile: known, reliable: true });
  profile.save.mockReset().mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());

const measure = async () => {
  await db.measurements.put({ id: "w", type: "body_weight", value: 70, date: today });
  await db.measurements.put({ id: "h", type: "height", value: 175, date: today });
};
const skipSetup = () => db.meta.put({ key: "food:setup_closed", value: true });
const show = () =>
  render(
    <>
      <FoodDay />
      <ConfirmDialogHost />
    </>,
  );
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** The plus button, then Food database in its menu. */
const openDatabase = () => {
  click("Log food");
  fireEvent.click(within(screen.getByRole("dialog", { name: "Log food" })).getByRole("button", { name: "Food database" }));
};
const type = (name: string, value: string) => fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
/** Two clicks before React can draw again. */
const doubleTap = (el: HTMLElement) =>
  act(() => {
    el.click();
    el.click();
  });
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const meals = async () => (await db.meals.toArray()).filter((m) => !m.deleted_at);
const foods = async () => (await db.foods.toArray()).filter((f) => !f.deleted_at);
const settings = () => db.food_settings.get(FOOD_SETTINGS_ID);
const openSearch = async () => {
  await screen.findByText("Log your first meal");
  openDatabase();
};
const addByHand = () => {
  click("Manual add");
  type("Food name", "Roti");
  type("Calories", "106");
  type("Weight, g", "40");
};

describe("double taps", () => {
  it("on Start logging stores one weight, one height and one settings row", async () => {
    show();
    await screen.findByText("About you");
    type("Weight", "70");
    type("Height", "175");
    await doubleTap(screen.getByRole("button", { name: "Start logging" }));
    await gone();
    expect(await db.measurements.count()).toBe(2);
    expect(await db.food_settings.count()).toBe(1);
  });

  it("on the plus of a dish logs one meal, and on Save dish stores one dish", async () => {
    await skipSetup();
    show();
    await openSearch();
    click("New dish");
    type("Dish name", "Curry");
    type("Serves it makes", "3");
    click("Add ingredient");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tofu" } });
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    click("Done");
    await doubleTap(screen.getByRole("button", { name: "Save dish" }));
    const plus = await screen.findByRole("button", { name: "Log 1 serve of Curry" });
    expect(await foods()).toHaveLength(1);
    await doubleTap(plus);
    await gone();
    expect(await meals()).toHaveLength(1);
    // The logged serve shows as already saved, so the bookmark cannot make a copy.
    fireEvent.click(await screen.findByRole("button", { name: /^Curry/ }));
    expect(screen.getByRole("button", { name: "Save to Saved foods" })).toHaveAttribute("aria-pressed", "true");
  });

  it("on Save of a supplement adds it once", async () => {
    await skipSetup();
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Edit goal" }));
    fireEvent.click(await screen.findByRole("button", { name: "Supplements" }));
    click("Add supplement");
    type("Name", "Zinc");
    type("Zinc, mg", "10");
    await doubleTap(within(screen.getByRole("dialog", { name: "Add supplement" })).getByRole("button", { name: "Save" }));
    await screen.findByText("Zinc 10 mg");
    expect((await settings())?.supplements).toHaveLength(1);
  });
});

describe("serves", () => {
  it("does not let a dish be saved with no, zero, negative, wordy or too many serves", async () => {
    await skipSetup();
    show();
    await openSearch();
    click("New dish");
    type("Dish name", "Curry");
    click("Add ingredient");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tofu" } });
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    click("Done");
    for (const bad of ["", "0", "0,0", "-2", "four", "101", "Infinity"]) {
      type("Serves it makes", bad);
      expect(screen.getByRole("button", { name: "Save dish" }), bad).toBeDisabled();
    }
  });
});

describe("manual add inside a meal", () => {
  it("adds to the meal being checked and logs nothing by itself", async () => {
    await skipSetup();
    show();
    await openSearch();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tofu" } });
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    click("Done");
    click("Add more");
    addByHand();
    await doubleTap(screen.getByRole("button", { name: "Save and add" }));
    const check = await screen.findByRole("dialog", { name: "Check and log" });
    await waitFor(() => expect(within(check).getByRole("button", { name: /^Roti/ })).toBeInTheDocument());
    expect(await foods()).toHaveLength(1);
    expect(await meals()).toHaveLength(0);
  });
});

describe("settings that have not loaded", () => {
  it("writes nothing from vitamins, supplements or Edit goal, then fills in when they arrive", async () => {
    cloud.on = true;
    // The vitamins link needs a logged meal or a supplement on the day.
    await saveMeal({ date: today, eaten_at: new Date().toISOString(), name: "Lunch", serves: 1, source: "search", ingredients: [] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Edit goal" }));
    expect(screen.getByRole("dialog", { name: "Edit goal" })).toHaveTextContent("have not loaded yet");
    click("Back");
    fireEvent.click(await screen.findByRole("button", { name: "Vitamins and minerals" }));
    click("Supplements");
    expect(screen.getByRole("dialog", { name: "Supplements" })).toHaveTextContent("have not loaded yet");
    expect(screen.queryByRole("button", { name: "Add supplement" })).toBeNull();
    expect(await settings()).toBeUndefined();
    await act(async () => {
      await db.meta.put({ key: "food:settings_loaded", value: true });
    });
    await screen.findByRole("button", { name: "Add supplement" });
  });

  it("shows no setup to an account whose settings arrive with targets", async () => {
    cloud.on = true;
    show();
    await screen.findByText("Log your first meal");
    await act(async () => {
      await saveFoodSettings({ kcal_goal: 2000 });
      await db.meta.put({ key: "food:settings_loaded", value: true });
    });
    await screen.findByText("Calories left");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("bad input", () => {
  it("does not store a birth date in the future on the profile", async () => {
    profile.load.mockResolvedValue({ profile: { ...known, birth_date: "" }, reliable: true });
    await measure();
    show();
    await screen.findByText("About you");
    // A date input's max does not stop a typed value outside a form.
    fireEvent.change(screen.getByLabelText("Birth date"), { target: { value: "2030-01-01" } });
    click("Start logging");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    const sent = profile.save.mock.calls.map((c) => c[0].birth_date as string);
    expect(sent.filter((b) => b > today)).toEqual([]);
  });

  it("does not let an impossible weight or height through setup", async () => {
    show();
    await screen.findByText("About you");
    for (const [field, value] of [["Weight", "0"], ["Weight", "-70"], ["Weight", "1,000"], ["Height", "1.75"], ["Height", "abc"]]) {
      type(field, value);
      expect(screen.getByRole("button", { name: "Start logging" }), `${field} ${value}`).toBeDisabled();
      type(field, "");
    }
    expect(await db.measurements.count()).toBe(0);
  });
});

describe("a write that fails", () => {
  it("says so when the plus cannot log a serve", async () => {
    await skipSetup();
    await db.foods.put({
      id: "22222222-2222-4222-8222-222222222222",
      kind: "saved",
      name: "Porridge",
      serves: 1,
      ingredients: [{ food_id: "afcd:tofu", name: "Tofu, firm", grams: 100, unit: "g", amount: 100, rough: false, per100: FILE.foods[0].per100 }],
      per100: null,
      units: null,
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });
    show();
    await openSearch();
    fireEvent.click(screen.getByRole("tab", { name: "Saved foods" }));
    const plus = await screen.findByRole("button", { name: "Log 1 serve of Porridge" });
    vi.spyOn(db.meals, "put").mockRejectedValue(new Error("QuotaExceededError"));
    fireEvent.click(plus);
    expect(await screen.findByRole("alert", undefined, { timeout: 2000 })).toHaveTextContent("Could not save");
  });
});
