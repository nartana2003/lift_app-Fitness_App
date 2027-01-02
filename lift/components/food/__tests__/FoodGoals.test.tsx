// @vitest-environment jsdom
// Setup, Edit goal, supplements, manual add, saved dishes and the Save bookmark.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { FoodDay } from "@/components/food/FoodDay";
import { lastDays } from "@/lib/food/day";
import { saveFoodSettings, saveMeal } from "@/lib/food/log";
import type { FoodFile } from "@/lib/food/types";
import { db, FOOD_SETTINGS_ID, type MealIngredient } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";

const FILE: FoodFile = {
  attribution: [],
  foods: [{ id: "afcd:tofu", name: "Tofu, firm", per100: { kcal: 144, protein: 15, carbs: 2, fat: 8, iron: 2.66 } }],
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
/** Always 30 years old, so the worked-out numbers do not change when the year does. */
const BORN = `${new Date().getFullYear() - 30}-01-01`;
const known = { name: "Sam", email: "", phone: "", gender: "male", birth_date: BORN };
const blank = { name: "Sam", email: "", phone: "", gender: "", birth_date: "" };
const tofu: MealIngredient = { food_id: "afcd:tofu", name: "Tofu, firm", grams: 200, unit: "g", amount: 200, rough: false, per100: FILE.foods[0].per100 };

beforeEach(async () => {
  cloud.on = false;
  await Promise.all(db.tables.map((t) => t.clear()));
  profile.load.mockReset().mockResolvedValue({ profile: known, reliable: true });
  profile.save.mockReset().mockResolvedValue(true);
});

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
const dialog = (name: string) => screen.getByRole("dialog", { name });
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const meals = async () => (await db.meals.toArray()).filter((m) => !m.deleted_at);
const foods = async () => (await db.foods.toArray()).filter((f) => !f.deleted_at);
const settings = () => db.food_settings.get(FOOD_SETTINGS_ID);

describe("first-time setup", () => {
  it("works out the targets, saves them as worked out and shows them on the day", async () => {
    await measure();
    show();
    await screen.findByRole("dialog", { name: "Set up Food" });
    // Lightly active and build muscle are the starting choices.
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2490"));
    expect(screen.getByRole("textbox", { name: "Protein a day" })).toHaveValue("112");
    expect(screen.queryByText("About you")).toBeNull();
    expect(screen.getByText(new RegExp(`From your Lift details: 70 kg, 175 cm, male, born 1 Jan ${BORN.slice(0, 4)}`))).toBeInTheDocument();
    click("Active");
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2810");
    click("Start logging");
    await gone();
    expect(await settings()).toMatchObject({ activity: "moderate", kcal_goal: null, protein_goal: null });
    expect(await screen.findByText("2,810")).toBeInTheDocument();
    expect(screen.getByText("Calories left")).toBeInTheDocument();
  });

  it("asks only for what is missing and stores it where the app keeps it", async () => {
    profile.load.mockResolvedValue({ profile: blank, reliable: true });
    show();
    await screen.findByRole("dialog", { name: "Set up Food" });
    await screen.findByText("About you");
    type("Weight", "70");
    type("Height", "175");
    fireEvent.change(screen.getByRole("combobox", { name: "Sex" }), { target: { value: "male" } });
    fireEvent.change(screen.getByLabelText("Birth date"), { target: { value: BORN } });
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2490");
    click("Start logging");
    await gone();
    expect((await db.measurements.toArray()).map((m) => [m.type, m.value]).sort()).toEqual([["body_weight", 70], ["height", 175]]);
    expect(profile.save).toHaveBeenCalledWith({ ...blank, gender: "male", birth_date: BORN }, blank);
    expect(await settings()).toMatchObject({ activity: "light", kcal_goal: null, protein_goal: null });
  });

  it("lets a user whose sex is other type the targets", async () => {
    profile.load.mockResolvedValue({ profile: { ...known, gender: "other" }, reliable: true });
    await measure();
    show();
    await screen.findByRole("dialog", { name: "Set up Food" });
    expect(await screen.findByText(/only worked out for male or female/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("");
    type("Calories a day", "0");
    expect(screen.getByRole("button", { name: "Start logging" })).toBeDisabled();
    type("Calories a day", "2,200");
    click("Start logging");
    await gone();
    expect(await settings()).toMatchObject({ kcal_goal: 2200, protein_goal: null });
    // Protein still follows the weight.
    expect(await screen.findByText("2,200")).toBeInTheDocument();
    expect(profile.save).not.toHaveBeenCalled();
  });

  it("never asks to save a profile that could not be read", async () => {
    profile.load.mockResolvedValue({ profile: blank, reliable: false });
    await measure();
    show();
    await screen.findByRole("dialog", { name: "Set up Food" });
    expect(await screen.findByText(/profile could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("uses weight and height that arrive after it opens, without asking", async () => {
    show();
    await screen.findByRole("textbox", { name: "Weight" });
    await act(measure);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Weight" })).toBeNull());
    expect(screen.queryByRole("textbox", { name: "Height" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2490");
  });

  it("reads the profile again once the settings are here", async () => {
    profile.load.mockResolvedValueOnce({ profile: blank, reliable: false });
    await measure();
    show();
    await screen.findByRole("dialog", { name: "Set up Food" });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2490"));
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("picks the activity level from recent workouts and lets it be changed", async () => {
    await measure();
    await db.workouts.bulkPut(
      [1, 3, 5, 6].map((d) => ({ id: `wk${d}`, started_at: new Date(Date.now() - d * 864e5).toISOString(), ended_at: new Date().toISOString(), notes: null, routine_id: null })),
    );
    show();
    await screen.findByText(/From your workouts: about 4 a week/);
    expect(screen.getByRole("button", { name: "Active" })).toHaveAttribute("aria-pressed", "true");
    click("Lightly active");
    click("Use this");
    click("Start logging");
    await gone();
    expect(await settings()).toMatchObject({ activity: "moderate" });
  });

  it("does not come back once closed, and writes no settings", async () => {
    const first = show();
    await screen.findByRole("dialog", { name: "Set up Food" });
    click("Back");
    await gone();
    first.unmount();
    show();
    await screen.findByText("Log your first meal");
    await waitFor(async () => expect(await db.meta.get("food:setup_closed")).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await settings()).toBeUndefined();
  });

  it("waits for the account's settings before showing or saving anything", async () => {
    cloud.on = true;
    show();
    await screen.findByText("Log your first meal");
    expect(screen.queryByRole("dialog")).toBeNull();
    click("Edit goal");
    expect(dialog("Edit goal")).toHaveTextContent("have not loaded yet");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    click("Back");
    expect(await settings()).toBeUndefined();
    expect(await db.outbox.toArray()).toHaveLength(0);
  });
});

describe("Edit goal", () => {
  beforeEach(async () => {
    await measure();
    await saveFoodSettings({ activity: "light" });
  });

  it("shows how the number is made, takes a typed one and goes back to the worked-out one", async () => {
    show();
    await screen.findByText("2,490");
    click("Edit goal");
    const goal = dialog("Edit goal");
    await within(goal).findByText("1,649");
    expect(goal).toHaveTextContent("x 1.375");
    expect(goal).toHaveTextContent("+10%");
    click(/^Activity/);
    click("Mostly sitting");
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2180");
    type("Calories a day", "2000");
    type("Protein", "150");
    click("Save");
    await gone();
    expect(await settings()).toMatchObject({ activity: "sedentary", kcal_goal: 2000, protein_goal: 150 });

    click("Edit goal");
    await screen.findByRole("textbox", { name: "Calories a day" });
    click("Use the worked-out values");
    click("Save");
    await gone();
    expect(await settings()).toMatchObject({ kcal_goal: null, protein_goal: null });
  });

  it("keeps what was typed while supplements are open over it", async () => {
    show();
    await screen.findByText("2,490");
    click("Edit goal");
    await screen.findByRole("textbox", { name: "Calories a day" });
    type("Calories a day", "1900");
    fireEvent.click(await screen.findByRole("button", { name: "Supplements" }));
    click("Done");
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("1900");
  });

  it("opens what to track with nothing logged, keeping what was typed", async () => {
    show();
    await screen.findByText("2,490");
    click("Edit goal");
    await screen.findByRole("textbox", { name: "Calories a day" });
    type("Calories a day", "1900");
    fireEvent.click(await screen.findByRole("button", { name: "Vitamins and minerals" }));
    const choose = dialog("What to track");
    fireEvent.click(within(choose).getByRole("switch", { name: "Iron" }));
    await waitFor(async () => expect((await settings())?.tracked).not.toContain("iron"));
    fireEvent.click(within(choose).getByRole("button", { name: "Done" }));
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("1900");
  });
});

describe("supplements", () => {
  it("adds, counts from today, switches off and removes, leaving past days", async () => {
    await skipSetup();
    const past = lastDays(today)[5];
    await saveMeal({ date: past, eaten_at: new Date(`${past}T12:00:00`).toISOString(), name: "Past", serves: 1, source: "search", ingredients: [tofu] });
    show();
    await screen.findByRole("button", { name: "Edit goal" });
    click("Edit goal");
    fireEvent.click(await screen.findByRole("button", { name: "Supplements" }));
    click("Add supplement");
    type("Name", "Iron tablet");
    const save = within(dialog("Add supplement")).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    type("Iron, mg", "5");
    fireEvent.click(save);
    await screen.findByText("Iron 5 mg");
    const toggle = screen.getByRole("switch", { name: "Iron tablet" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect((await settings())?.supplement_log).toMatchObject([{ from: today, until: null, nutrients: { iron: 5 } }]);
    click("Done");
    click("Back");

    click("Vitamins and minerals");
    expect(dialog("Vitamins and minerals")).toHaveTextContent("5Ironof 8 mg");
    fireEvent.click(await screen.findByRole("button", { name: "Supplements" }));
    fireEvent.click(screen.getByRole("switch", { name: "Iron tablet" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Iron tablet" })).toHaveAttribute("aria-checked", "false"));
    click(/^Iron tablet\s*Iron/);
    click("Remove");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(async () => expect((await settings())?.supplements).toEqual([]));
  });
});

describe("own foods and dishes", () => {
  beforeEach(skipSetup);

  it("adds a food by hand, logs it and lists it in My foods", async () => {
    show();
    await screen.findByText("Log your first meal");
    openDatabase();
    click("Manual add");
    const save = screen.getByRole("button", { name: "Save and log" });
    expect(save).toBeDisabled();
    type("Food name", "Roti");
    type("Calories", "106");
    type("Weight, g", "40");
    type("Protein, g", "3");
    fireEvent.click(save);
    fireEvent.click(save);
    await gone();
    expect(await foods()).toHaveLength(1);
    expect(await meals()).toMatchObject([{ name: "Roti", source: "manual", ingredients: [{ grams: 40, unit: "serve", amount: 1 }] }]);
    const row = await screen.findByRole("button", { name: /^Roti/ });
    expect(within(row).getByText("106 kcal")).toBeInTheDocument();
    expect(within(row).getByText("3 g protein")).toBeInTheDocument();

    openDatabase();
    fireEvent.click(screen.getByRole("tab", { name: "My foods" }));
    // The logged meal behind the screen is also called Roti.
    await waitFor(() => fireEvent.click(within(dialog("Food database")).getByRole("button", { name: /^Roti/ })));
    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("1");
    click("Back");
    fireEvent.click(await screen.findByRole("button", { name: "Remove Roti" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await screen.findByText("Foods you add by hand appear here.");
    expect(await meals()).toHaveLength(1);
  });

  it("builds a dish with serves and logs one serve in one tap", async () => {
    show();
    await screen.findByText("Log your first meal");
    openDatabase();
    click("New dish");
    type("Dish name", "Tofu curry");
    type("Serves it makes", "4");
    click("Add ingredient");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tofu" } });
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    type("Amount", "400");
    click("Done");
    // 400 g is 576 kcal, so 144 a serve.
    expect(dialog("New dish")).toHaveTextContent("144 kcal");
    click("Save dish");
    expect(await screen.findByRole("tab", { name: "Saved foods" })).toHaveAttribute("aria-selected", "true");
    expect(await foods()).toMatchObject([{ kind: "dish", name: "Tofu curry", serves: 4, ingredients: [{ grams: 400 }] }]);
    expect(await meals()).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Log 1 serve of Tofu curry" }));
    await gone();
    expect(await meals()).toMatchObject([{ name: "Tofu curry", source: "saved", serves: 1, ingredients: [{ grams: 100 }] }]);
  });

  it("asks before throwing a dish away", async () => {
    show();
    await screen.findByText("Log your first meal");
    openDatabase();
    click("New dish");
    type("Dish name", "Soup");
    click("Back");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await screen.findByRole("dialog", { name: "Food database" });
    expect(await foods()).toHaveLength(0);
  });

  it("saves a meal with the bookmark without logging it, and takes it off again", async () => {
    show();
    await screen.findByText("Log your first meal");
    openDatabase();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tofu" } });
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    click("Done");
    const bookmark = screen.getByRole("button", { name: "Save to Saved foods" });
    expect(bookmark.closest("header")).not.toBeNull();
    expect(bookmark).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(bookmark);
    await waitFor(() => expect(bookmark).toHaveAttribute("aria-pressed", "true"));
    // The save must have finished before the next tap counts.
    await waitFor(() => expect(bookmark).toBeEnabled());
    expect(await foods()).toMatchObject([{ kind: "saved", name: "Tofu, firm", serves: 1 }]);
    expect(await meals()).toHaveLength(0);
    fireEvent.click(bookmark);
    await waitFor(() => expect(bookmark).toHaveAttribute("aria-pressed", "false"));
    expect(await foods()).toHaveLength(0);
  });
});

describe("saved rows, units and failures", () => {
  const porridge = {
    id: "33333333-3333-4333-8333-333333333333",
    kind: "dish" as const,
    name: "Tofu curry",
    serves: 2,
    ingredients: [tofu],
    per100: null,
    units: null,
    updated_at: new Date().toISOString(),
    deleted_at: null,
  };
  const openSaved = async () => {
    await skipSetup();
    await db.foods.put(porridge);
    show();
    await screen.findByText("Log your first meal");
    openDatabase();
    fireEvent.click(screen.getByRole("tab", { name: "Saved foods" }));
  };

  it("keeps a dish's name when its row is opened, and the bookmark asks before removing it", async () => {
    await openSaved();
    fireEvent.click(await screen.findByRole("button", { name: /^Tofu curry/ }));
    expect(screen.getByRole("textbox", { name: "Meal name" })).toHaveValue("Tofu curry");
    const bookmark = screen.getByRole("button", { name: "Save to Saved foods" });
    await waitFor(() => expect(bookmark).toHaveAttribute("aria-pressed", "true"));
    fireEvent.click(bookmark);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(await foods()).toHaveLength(1);
    fireEvent.click(bookmark);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(async () => expect(await foods()).toHaveLength(0));
    // The removal must have finished before the next tap counts.
    await waitFor(() => expect(screen.getByRole("button", { name: "Log it" })).toBeEnabled());
    click("Log it");
    await gone();
    expect(await meals()).toMatchObject([{ name: "Tofu curry", source: "saved" }]);
  });

  it("says when a saved food cannot be removed, and keeps it", async () => {
    await openSaved();
    const remove = await screen.findByRole("button", { name: "Remove Tofu curry" });
    const put = vi.spyOn(db.foods, "put").mockRejectedValue(new Error("QuotaExceededError"));
    fireEvent.click(remove);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not remove");
    put.mockRestore();
    expect(await foods()).toHaveLength(1);
  });

  it("edits and removes an ingredient of a dish", async () => {
    await skipSetup();
    show();
    await screen.findByText("Log your first meal");
    openDatabase();
    click("New dish");
    click("Add ingredient");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tofu" } });
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    click("Done");
    click(/^Tofu, firm/);
    type("Amount", "300");
    click("Done");
    expect(dialog("New dish")).toHaveTextContent("300 g, 432 kcal");
    click(/^Tofu, firm/);
    click("Remove ingredient");
    expect(dialog("New dish")).toHaveTextContent("Add everything that went in.");
  });

  it("takes the setup weight in pounds and stores kilograms", async () => {
    await db.meta.put({ key: "settings", value: { unit: "lb" } });
    show();
    await screen.findByText("About you");
    await screen.findByText("lb");
    type("Weight", "154.32");
    type("Height", "175");
    expect(screen.getByRole("textbox", { name: "Protein a day" })).toHaveValue("112");
    click("Start logging");
    await gone();
    expect((await db.measurements.where("type").equals("body_weight").first())?.value).toBe(70);
  });

  it("does not undo a goal changed elsewhere while Edit goal is open", async () => {
    await measure();
    await saveFoodSettings({ activity: "light" });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Edit goal" }));
    await screen.findByRole("textbox", { name: "Protein" });
    await act(async () => {
      await saveFoodSettings({ kcal_goal: 2100 });
    });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2100"));
    type("Protein", "150");
    click("Save");
    await gone();
    expect(await settings()).toMatchObject({ activity: "light", kcal_goal: 2100, protein_goal: 150 });
  });
});

describe("what to track", () => {
  it("opens from the vitamins screen and drops a nutrient from the list when it is switched off", async () => {
    await skipSetup();
    await saveMeal({ date: today, eaten_at: new Date().toISOString(), name: "Tofu", serves: 1, source: "search", ingredients: [tofu] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Vitamins and minerals" }));
    expect(dialog("Vitamins and minerals")).toHaveTextContent("Iron");
    click("Choose");
    const choose = dialog("What to track");
    expect(choose).toHaveTextContent("13 of 13 on");
    fireEvent.click(within(choose).getByRole("switch", { name: "Iron" }));
    await waitFor(async () => expect((await settings())?.tracked).not.toContain("iron"));
    fireEvent.click(within(choose).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "What to track" })).toBeNull());
    await waitFor(() => expect(dialog("Vitamins and minerals")).not.toHaveTextContent("Iron"));
    expect(dialog("Vitamins and minerals")).toHaveTextContent("Zinc");
  });
});
