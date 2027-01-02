// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { FoodDay } from "@/components/food/FoodDay";
import { lastDays } from "@/lib/food/day";
import { saveMeal, saveUserFood } from "@/lib/food/log";
import type { FoodFile } from "@/lib/food/types";
import { db, FOOD_SETTINGS_ID, type MealIngredient } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";

const FILE: FoodFile = {
  attribution: ["Contains data from a test source: https://example.org/licence"],
  foods: [
    { id: "afcd:tofu", name: "Tofu, firm", per100: { kcal: 144, protein: 15, carbs: 2, fat: 8, iron: 2.66 } },
    { id: "afcd:rice", name: "Rice, white, boiled", per100: { kcal: 130, protein: 3, carbs: 28, fat: 0 }, units: { cup: 158 } },
  ],
};
const loadFoods = vi.hoisted(() => vi.fn());
vi.mock("@/lib/food/load", () => ({ loadFoods }));
const loadProfile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/profile", () => ({
  loadProfileStatus: async () => ({ profile: await loadProfile(), reliable: true }),
  saveProfile: vi.fn(async () => true),
  emptyProfile: () => ({ name: "", email: "", phone: "", gender: "", birth_date: "" }),
}));

const today = dayKey(new Date());
const yesterday = lastDays(today)[5];

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  // The first-time setup has its own tests (FoodGoals.test.tsx).
  await db.meta.put({ key: "food:setup_closed", value: true });
  loadFoods.mockReset();
  loadFoods.mockResolvedValue(FILE);
  loadProfile.mockReset();
  loadProfile.mockResolvedValue({ gender: "", birth_date: "" });
});

const show = () =>
  render(
    <>
      <FoodDay />
      <ConfirmDialogHost />
    </>,
  );

const dialog = (name: string) => screen.getByRole("dialog", { name });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** The plus button, then Food database in its menu. */
const openDatabase = () => {
  click("Log food");
  fireEvent.click(within(screen.getByRole("dialog", { name: "Log food" })).getByRole("button", { name: "Food database" }));
};
const stored = async () => (await db.meals.toArray()).filter((m) => !m.deleted_at);

/** Delete in the ingredient's menu, then confirm. */
const deleteFood = async (title: string) => {
  click("More options");
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm).toHaveTextContent(title);
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
};

const tofu: MealIngredient = { food_id: "afcd:tofu", name: "Tofu, firm", grams: 200, unit: "g", amount: 200, rough: false, per100: FILE.foods[0].per100 };
const seed = (date = today, name = "Tofu lunch") =>
  saveMeal({ date, eaten_at: new Date(`${date}T12:00:00`).toISOString(), name, serves: 1, source: "search", ingredients: [tofu] });

async function search(text: string) {
  fireEvent.change(await screen.findByRole("searchbox", { name: "Search foods" }), { target: { value: text } });
}

describe("Food day", () => {
  it("shows the empty day, with every way to log behind the plus button, and no targets without goals", async () => {
    show();
    expect(await screen.findByText("Log your first meal")).toBeInTheDocument();
    expect(screen.getByText("Tap the plus button to add food.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Food database" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Log food" }));
    expect(screen.getByRole("button", { name: "Food database" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Say it" })).toBeInTheDocument();
    expect(screen.getByLabelText("Photo")).toHaveAttribute("accept", "image/*");
    expect(screen.getByRole("button", { name: "Barcode" })).toBeInTheDocument();
    expect(screen.getByText("Calories eaten")).toBeInTheDocument();
    expect(screen.queryByText("Calories left")).toBeNull();
    expect(within(screen.getByRole("group", { name: "Days" })).getAllByRole("button")).toHaveLength(30);
  });

  it("scrolls back past 30 days to the oldest logged meal", async () => {
    const old = lastDays(today, 45)[0];
    await seed(old);
    show();
    const strip = () => within(screen.getByRole("group", { name: "Days" })).getAllByRole("button");
    await waitFor(() => expect(strip()).toHaveLength(45));
    fireEvent.click(strip()[0]);
    expect(await screen.findByRole("button", { name: /Tofu lunch/ })).toBeInTheDocument();
  });

  it("searches, picks a unit, checks and logs, storing nothing before Log it", async () => {
    show();
    openDatabase();
    await search("rice");
    fireEvent.click(await screen.findByRole("button", { name: /Rice, white, boiled/ }));
    click("Cup");
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "1.5" } });
    click("Done");
    expect(dialog("Check and log")).toBeInTheDocument();
    expect(screen.getByText(/1.5 cups/)).toBeInTheDocument();
    click("More serves");
    expect(await stored()).toHaveLength(0);
    const log = screen.getByRole("button", { name: "Log it" });
    fireEvent.click(log);
    fireEvent.click(log);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const meals = await stored();
    expect(meals).toHaveLength(1);
    expect(meals[0]).toMatchObject({ date: today, name: "Rice, white, boiled", serves: 1.5, source: "search" });
    expect(meals[0].ingredients[0]).toMatchObject({ grams: 237, unit: "cup", amount: 1.5 });
    // 2.37 x 130 x 1.5
    expect((await screen.findAllByText("462")).length).toBeGreaterThan(0);
    // Iron is not listed for rice: never shown as zero.
    click("Vitamins and minerals");
    const vitamins = dialog("Vitamins and minerals");
    expect(within(vitamins).getAllByText("Not listed")).toHaveLength(13);
  });

  it("refuses an amount that is not above zero", async () => {
    show();
    openDatabase();
    await search("tofu");
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    for (const value of ["", "0", "abc"]) {
      fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value } });
      expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
    }
  });

  it("reads a thousands comma in the amount as thousands", async () => {
    show();
    openDatabase();
    await search("tofu");
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "1,000" } });
    click("Done");
    expect(screen.getByText(/1000 g/)).toBeInTheDocument();
  });

  it("asks before throwing away an unlogged meal", async () => {
    show();
    openDatabase();
    await search("tofu");
    fireEvent.click(await screen.findByRole("button", { name: /Tofu, firm/ }));
    click("Done");
    click("Back");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(dialog("Check and log")).toBeInTheDocument();
    click("Back");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await stored()).toHaveLength(0);
  });

  it("edits a logged meal: change an amount, add a food, remove it and save over the same meal", async () => {
    const meal = await seed();
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Amount per serve" }), { target: { value: "300" } });
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await stored())[0].ingredients[0].grams).toBe(300);
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    click("More options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Add more" }));
    await search("rice");
    fireEvent.click(await screen.findByRole("button", { name: /Rice, white, boiled/ }));
    click("Done");
    fireEvent.click(within(dialog("Edit meal")).getByRole("button", { name: /Rice, white/ }));
    await deleteFood("Delete this food?");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit ingredient" })).toBeNull());
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const meals = await stored();
    expect(meals).toHaveLength(1);
    expect(meals[0]).toMatchObject({ id: meal.id, name: "Tofu lunch" });
    expect(meals[0].ingredients.map((i) => i.grams)).toEqual([300]);
  });

  it("shows a logged meal's name, totals and foods, with no name box, serves or delete", async () => {
    await saveMeal({ date: today, eaten_at: new Date(`${today}T12:00:00`).toISOString(), name: "Tofu lunch", serves: 1, source: "search", ingredients: [tofu, { ...tofu, food_id: "afcd:rice", name: "Rice, white, boiled" }] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    const edit = within(dialog("Edit meal"));
    expect(edit.getByRole("heading", { name: "Tofu lunch" })).toBeInTheDocument();
    expect(edit.getByRole("button", { name: /^Tofu, firm200 g, \d+ kcal$/ })).toBeInTheDocument();
    expect(edit.queryByRole("textbox", { name: "Meal name" })).toBeNull();
    expect(edit.queryByRole("button", { name: "More serves" })).toBeNull();
    expect(edit.getByText("Calories")).toBeInTheDocument();
    expect(edit.getByText("Protein")).toBeInTheDocument();
    for (const name of ["Delete", "Log again"]) expect(edit.queryByRole("button", { name })).toBeNull();
    expect(edit.getByRole("button", { name: "Fix it" })).toBeEnabled();
  });

  it("renames the only food and counts serves, saving at once, and the meal takes the name", async () => {
    const meal = await seed();
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "  Market tofu " } });
    click("More serves");
    click("More serves");
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit ingredient" })).toBeNull());
    const [saved] = await stored();
    expect(saved).toMatchObject({ id: meal.id, name: "Market tofu", serves: 1, ingredients: [{ name: "Market tofu", grams: 400, amount: 400, serves: 2 }] });
    // Opened again it shows one serve's amount.
    fireEvent.click(await screen.findByRole("button", { name: /Market tofu/ }));
    expect(screen.getByRole("textbox", { name: "Amount per serve" })).toHaveValue("200");
    expect(screen.getByRole("status", { name: "Serves" })).toHaveTextContent("2");
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: " " } });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("moves a meal's own serves onto its foods, keeping a name of the user's", async () => {
    await saveMeal({ date: today, eaten_at: new Date(`${today}T12:00:00`).toISOString(), name: "My lunch", serves: 1.5, source: "saved", ingredients: [tofu, { ...tofu, food_id: "afcd:rice", name: "Rice, white, boiled" }] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: /My lunch/ }));
    fireEvent.click(within(dialog("Edit meal")).getByRole("button", { name: /Rice, white/ }));
    expect(screen.getByRole("status", { name: "Serves" })).toHaveTextContent("1.5");
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit ingredient" })).toBeNull());
    const [saved] = await stored();
    expect(saved).toMatchObject({ name: "My lunch", serves: 1 });
    expect(saved.ingredients.map((i) => [i.grams, i.serves])).toEqual([
      [300, 1.5],
      [300, 1.5],
    ]);
  });

  it("deleting the only food deletes the meal, after confirming, keeping the row marked for sync", async () => {
    const meal = await seed();
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    click("More options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect((await db.meals.get(meal.id))?.deleted_at).toBeFalsy();
    await deleteFood("Delete this food?");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await db.meals.get(meal.id))?.deleted_at).toBeTruthy();
    // It was the only meal, so this is the first-meal state again.
    expect(await screen.findByText("Log your first meal")).toBeInTheDocument();
  });

  it("copies a food from a past day to today, leaving the old meal", async () => {
    const meal = await seed(yesterday);
    show();
    const days = within(screen.getByRole("group", { name: "Days" })).getAllByRole("button");
    fireEvent.click(days.at(-2)!);
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    click("More options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy to day" }));
    const copy = within(dialog("Copy to day"));
    expect(copy.getByLabelText("Day")).toHaveValue(today);
    fireEvent.change(copy.getByLabelText("Day"), { target: { value: "" } });
    expect(copy.getByRole("button", { name: "Copy" })).toBeDisabled();
    fireEvent.change(copy.getByLabelText("Day"), { target: { value: today } });
    fireEvent.click(copy.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copied to today.")).toBeInTheDocument();
    const meals = await stored();
    expect(meals.map((m) => m.date).sort()).toEqual([yesterday, today]);
    expect(meals.find((m) => m.id === meal.id)?.date).toBe(yesterday);
    expect(meals.find((m) => m.id !== meal.id)).toMatchObject({ name: "Tofu lunch", ingredients: [{ grams: 200 }] });
  });

  /** The dots on the only logged card, then one of its choices. */
  const mealMenu = async (choice: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Meal options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: choice }));
  };

  it("duplicates a whole meal from its card, to today unless another day is picked, with its photo", async () => {
    // fake-indexeddb does not give a Blob back as one.
    const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:photo");
    const rice: MealIngredient = { ...tofu, food_id: "afcd:rice", name: "Rice, white, boiled", per100: FILE.foods[1].per100 };
    const meal = await saveMeal({ date: today, eaten_at: new Date(`${today}T00:01:00`).toISOString(), name: "Tofu bowl", serves: 2, source: "text", ingredients: [tofu, rice] }, new Date(), new Blob(["x"], { type: "image/jpeg" }));
    show();
    expect(await screen.findByRole("button", { name: "Meal options" })).toHaveAccessibleDescription("Tofu bowl");
    await mealMenu("Duplicate");
    const sheet = within(dialog("Duplicate meal"));
    expect(sheet.getByLabelText("Day")).toHaveValue(today);
    fireEvent.change(sheet.getByLabelText("Day"), { target: { value: yesterday } });
    fireEvent.click(sheet.getByRole("button", { name: "Duplicate" }));
    expect(await screen.findByText(/^Copied to (?!today)/)).toBeInTheDocument();
    // Still on today, where the copy is not shown.
    expect(screen.getAllByRole("button", { name: /Tofu bowl/ })).toHaveLength(1);

    await mealMenu("Duplicate");
    fireEvent.click(within(dialog("Duplicate meal")).getByRole("button", { name: "Duplicate" }));
    expect(await screen.findByText("Copied to today.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Tofu bowl/ })).toHaveLength(2));

    const meals = await stored();
    expect(meals.map((m) => m.date).sort()).toEqual([yesterday, today, today]);
    for (const m of meals) {
      expect(m).toMatchObject({ name: "Tofu bowl", serves: 2, ingredients: [{ grams: 200 }, { name: "Rice, white, boiled" }] });
      expect(await db.meal_photos.get(m.id)).toBeTruthy();
    }
    expect(new Set(meals.map((m) => m.id)).size).toBe(3);
    expect(meals.some((m) => m.id === meal.id)).toBe(true);
    // Close the screen first: a photo that loads late must still get the fake address.
    cleanup();
    url.mockRestore();
  });

  it("deletes a whole meal from its card, only after confirming", async () => {
    await saveMeal({ date: today, eaten_at: new Date().toISOString(), name: "Tofu twice", serves: 1, source: "search", ingredients: [tofu, tofu] });
    show();
    await mealMenu("Delete");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(await stored()).toHaveLength(1);
    await mealMenu("Delete");
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("Delete this meal?");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(async () => expect(await stored()).toHaveLength(0));
  });

  it("closes the card's menu and day sheet without copying, and says when a copy fails", async () => {
    await seed();
    show();
    const dots = await screen.findByRole("button", { name: "Meal options" });
    fireEvent.click(dots);
    fireEvent.keyDown(document, { key: "a" });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(dots).toHaveFocus();
    fireEvent.click(dots);
    click("Close menu");
    expect(screen.queryByRole("menu")).toBeNull();
    await mealMenu("Duplicate");
    fireEvent.click(within(dialog("Duplicate meal")).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await stored()).toHaveLength(1);

    const put = vi.spyOn(db.meals, "put").mockRejectedValue(new Error("full"));
    await mealMenu("Duplicate");
    fireEvent.click(within(dialog("Duplicate meal")).getByRole("button", { name: "Duplicate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not duplicate this meal. Try again.");
    put.mockRestore();
  });

  it("opens the only food of a meal directly, and Back goes to the day", async () => {
    await seed();
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    expect(screen.queryByRole("dialog", { name: "Edit meal" })).toBeNull();
    expect(within(dialog("Edit ingredient")).getByRole("textbox", { name: "Name" })).toHaveValue("Tofu lunch");
    click("Back");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await stored())[0].ingredients[0].name).toBe("Tofu, firm");
  });

  it("adds a second food from the only food's menu, keeping an unsaved amount, which makes it a meal", async () => {
    await seed();
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Amount per serve" }), { target: { value: "250" } });
    click("More options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Add more" }));
    // Leaving the search comes back to the food as it was.
    click("Back");
    expect(screen.getByRole("textbox", { name: "Amount per serve" })).toHaveValue("250");
    click("More options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Add more" }));
    await search("rice");
    fireEvent.click(await screen.findByRole("button", { name: /Rice, white, boiled/ }));
    click("Done");
    expect(within(dialog("Edit meal")).getAllByRole("listitem")).toHaveLength(2);
    expect((await stored())[0].ingredients).toHaveLength(1);
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await stored())[0].ingredients.map((i) => i.grams)).toEqual([250, 100]);
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    expect(dialog("Edit meal")).toBeInTheDocument();
  });

  it("saves the only food to Saved foods with the bookmark, and takes it off again", async () => {
    await seed();
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    const saved = async () => (await db.foods.toArray()).filter((f) => !f.deleted_at);
    const bookmark = screen.getByRole("button", { name: "Save to Saved foods" });
    expect(bookmark).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(bookmark);
    expect(await screen.findByText("Saved to Saved foods.")).toBeInTheDocument();
    expect(await saved()).toMatchObject([{ kind: "saved", name: "Tofu lunch" }]);
    await waitFor(() => expect(bookmark).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(bookmark).toBeEnabled());
    fireEvent.click(bookmark);
    expect(await screen.findByText("Removed from Saved foods.")).toBeInTheDocument();
    expect(await saved()).toHaveLength(0);
  });

  it("closes the menu with Escape or a tap outside", async () => {
    await seed();
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Tofu lunch/ }));
    click("More options");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    click("More options");
    click("Close menu");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("logs to a past day, and offers the usual meal there", async () => {
    await seed(lastDays(today)[3]);
    await seed(lastDays(today)[4]);
    show();
    fireEvent.click(within(screen.getByRole("group", { name: "Days" })).getAllByRole("button").at(-2)!);
    fireEvent.click(await screen.findByRole("button", { name: "Add usual meal" }));
    expect(await stored()).toHaveLength(2);
    click("Log it");
    await waitFor(async () => expect((await stored()).filter((m) => m.date === yesterday)).toHaveLength(1));
  });

  it("shows calories and protein left from stored goals, counts supplements and saves no settings", async () => {
    await db.food_settings.put({
      id: FOOD_SETTINGS_ID,
      activity: null,
      kcal_goal: 2000,
      protein_goal: 120,
      tracked: ["iron"],
      supplements: [],
      supplement_log: [{ id: "s", name: "Iron tablet", nutrients: { iron: 5 }, from: "2000-01-01", until: null }],
      diet: "anything",
      never_suggest: [],
      updated_at: new Date().toISOString(),
    });
    await seed();
    show();
    expect(await screen.findByText("1,712")).toBeInTheDocument();
    expect(screen.getByText("Calories left")).toBeInTheDocument();
    expect(screen.getByText("Protein left")).toBeInTheDocument();
    // Worked out from the calorie goal; no sex is set here, so fibre has no target, and tofu lists no sugar or sodium.
    for (const label of ["Carbs left", "Fat left", "Sodium", "Sugar", "Fibre"]) expect(screen.getByText(label)).toBeInTheDocument();
    // A tap on any card switches them all; those without a target or a value stay as they are.
    const card = (name: RegExp) => screen.getByRole("button", { name });
    fireEvent.click(card(/Protein left/));
    expect(card(/Calories eaten/)).toHaveTextContent("288 / 2,000");
    expect(card(/Protein eaten/)).toHaveTextContent(/^\d+ \/ 120 g/);
    for (const label of ["Sodium", "Sugar", "Fibre"]) expect(screen.getByText(label)).toBeInTheDocument();
    fireEvent.click(card(/Calories eaten/));
    expect(card(/Protein left/)).toBeInTheDocument();
    click("Vitamins and minerals");
    // 200 g of tofu (5.32 mg) and the 5 mg tablet; only the tracked one is listed.
    const vitamins = dialog("Vitamins and minerals");
    expect(within(vitamins).getByText("10")).toBeInTheDocument();
    expect(within(vitamins).getAllByRole("listitem")).toHaveLength(1);
    expect(await db.outbox.toArray()).toHaveLength(1);
  });

  it("counts sugar down from its daily limit, and says when it is over", async () => {
    const drink = (sugar: number): MealIngredient => ({ ...tofu, name: "Soft drink", per100: { kcal: 40, sugar } });
    const log = (name: string, sugar: number) => saveMeal({ date: today, eaten_at: new Date(`${today}T12:00:00`).toISOString(), name, serves: 1, source: "search", ingredients: [drink(sugar)] });
    await log("Small drink", 15);
    show();
    expect(await screen.findByRole("button", { name: /Sugar left/ })).toHaveTextContent("60 g");
    await log("Big drink", 40);
    const over = await screen.findByRole("button", { name: /Sugar over/ });
    expect(over).toHaveTextContent("20 g");
    fireEvent.click(over);
    expect(screen.getByRole("button", { name: /Sugar eaten/ })).toHaveTextContent("110 / 90 g");
  });

  it("searches the user's own foods and logs one serve of a saved dish", async () => {
    await saveUserFood({ kind: "dish", name: "My dal", serves: 2, ingredients: [tofu], per100: null, units: null });
    show();
    openDatabase();
    await search("dal");
    fireEvent.click(await screen.findByRole("button", { name: /^My dal/ }));
    click("Log it");
    await waitFor(async () => expect(await stored()).toHaveLength(1));
    expect((await stored())[0]).toMatchObject({ source: "saved", ingredients: [{ grams: 100 }] });
  });

  it("credits the food data", async () => {
    show();
    openDatabase();
    await screen.findByRole("searchbox");
    await waitFor(() => expect(loadFoods).toHaveBeenCalled());
    click("About the food data");
    expect(await screen.findByRole("link", { name: "https://example.org/licence" })).toBeInTheDocument();
    click("Back");
    expect(dialog("Food database")).toBeInTheDocument();
  });

  it("says when the database cannot load and tries again", async () => {
    loadFoods.mockResolvedValueOnce(null);
    show();
    openDatabase();
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be loaded");
    click("Try again");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await search("tofu");
    expect(await screen.findByRole("button", { name: /Tofu, firm/ })).toBeInTheDocument();
  });
});

describe("vitamin targets", () => {
  it("shows each against the target for the profile's age and sex", async () => {
    loadProfile.mockResolvedValue({ gender: "female", birth_date: "2000-01-01" });
    await seed();
    show();
    await screen.findByRole("button", { name: /Tofu lunch/ });
    click("Vitamins and minerals");
    const vitamins = dialog("Vitamins and minerals");
    // 200 g of tofu at 2.66 mg per 100 g, against 18 mg.
    await waitFor(() => expect(vitamins).toHaveTextContent("5.3Ironof 18 mg"));
    expect(within(vitamins).queryByRole("link")).toBeNull();
  });

  it("asks for sex and birth date instead of guessing", async () => {
    await seed();
    show();
    await screen.findByRole("button", { name: /Tofu lunch/ });
    click("Vitamins and minerals");
    const vitamins = dialog("Vitamins and minerals");
    expect(within(vitamins).getByRole("link", { name: "Add your sex and birth date in Profile" })).toHaveAttribute("href", "/profile");
    expect(vitamins).not.toHaveTextContent("of 18 mg");
  });
});
