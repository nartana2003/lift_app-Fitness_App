// @vitest-environment jsdom
// The learned calorie goal on the Food screen and on Edit goal.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FoodDay } from "@/components/food/FoodDay";
import { weightText } from "@/components/food/GoalCheck";
import { lastDays } from "@/lib/food/day";
import { saveFoodSettings, saveMeal } from "@/lib/food/log";
import type { FoodFile } from "@/lib/food/types";
import { db, FOOD_SETTINGS_ID } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";

const FILE: FoodFile = { attribution: [], foods: [] };
vi.mock("@/lib/food/load", () => ({ loadFoods: async () => FILE }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: false }));
vi.mock("@/lib/profile", () => ({
  loadProfileStatus: async () => ({ profile: { name: "", email: "", phone: "", gender: "male", birth_date: "1996-01-01" }, reliable: true }),
  saveProfile: vi.fn(),
  emptyProfile: () => ({ name: "", email: "", phone: "", gender: "", birth_date: "" }),
}));

const today = dayKey(new Date());
const past = lastDays(today, 29).slice(0, -1);

/** `days` full days of 2,400 kcal and a weigh-in every third day, losing 0.25 kg a week. */
async function log(days = 21, weighIns = 10, goal: number | null = 2050) {
  await db.meta.put({ key: "goals", value: { goalType: "fat_loss" } });
  await db.measurements.put({ id: "h", type: "height", value: 180, date: past[0] });
  for (let i = 0; i < weighIns; i++) await db.measurements.put({ id: `w${i}`, type: "body_weight", value: 80 - (0.25 / 7) * i * 3, date: past[i * 3] });
  for (const date of past.slice(0, days))
    await saveMeal({ date, eaten_at: `${date}T12:00:00.000Z`, name: "All food", serves: 1, source: "manual", ingredients: [{ food_id: "own", name: "All food", grams: 1000, unit: "g", amount: 1000, rough: false, per100: { kcal: 240 } }] });
  await saveFoodSettings({ activity: "light", kcal_goal: goal });
}
const settings = () => db.food_settings.get(FOOD_SETTINGS_ID);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const card = () => screen.findByRole("region", { name: "Calorie goal suggestion" });
const editGoal = async () => {
  await screen.findByText("Calories eaten").catch(() => {});
  click("Edit goal");
  return screen.findByRole("region", { name: "What you burn" });
};

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("on the Food screen", () => {
  it("suggests the goal with its reasons, and Use saves it", async () => {
    await log();
    render(<FoodDay />);
    const c = await card();
    expect(c).toHaveTextContent("You ate2,400 a day");
    expect(c).toHaveTextContent("Your weightdown 0.25 kg a week");
    expect(c).toHaveTextContent("So you burn about2,675 a day");
    expect(c).toHaveTextContent("Only use this if you logged everything.");
    expect((await settings())!.kcal_goal).toBe(2050);
    click("Use 2,275");
    await waitFor(async () => expect((await settings())!.kcal_goal).toBe(2275));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Calorie goal suggestion" })).toBeNull());
    expect(await editGoal()).toHaveTextContent("This goal is right for losing fat.");
  });

  it("Not now changes nothing, hides it, and Edit goal still has it", async () => {
    await log();
    render(<FoodDay />);
    await card();
    click("Not now");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Calorie goal suggestion" })).toBeNull());
    expect((await settings())!.kcal_goal).toBe(2050);
    expect(within(await editGoal()).getByRole("button", { name: "Use 2,275" })).toBeInTheDocument();
  });

  it("says which way the first guess was off", async () => {
    await log(21, 10, null);
    render(<FoodDay />);
    // The formula gives 2,080 here.
    expect(await card()).toHaveTextContent("You burn more than we guessed");
  });

  it("shows nothing while there is too little logged, or on another day", async () => {
    await log(9, 3);
    render(<FoodDay />);
    const c = await editGoal();
    expect(c).toHaveTextContent("Full days of food9 of 14");
    expect(c).toHaveTextContent("Weigh-ins3 of 6");
    expect(screen.queryByRole("region", { name: "Calorie goal suggestion" })).toBeNull();
  });

  it("keeps the card and says so when saving fails", async () => {
    await log();
    render(<FoodDay />);
    await card();
    const put = vi.spyOn(db.food_settings, "put").mockRejectedValue(new Error("full"));
    click("Use 2,275");
    expect(await screen.findByText("Could not save the new goal. Try again.")).toBeInTheDocument();
    put.mockRestore();
  });
});

describe("on Edit goal", () => {
  it("Use fills the box and only Save stores it", async () => {
    await log();
    render(<FoodDay />);
    await card();
    const c = await editGoal();
    fireEvent.click(within(c).getByRole("button", { name: "Use 2,275" }));
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("2275");
    expect(c).toHaveTextContent("Tap Save to use this goal.");
    expect((await settings())!.kcal_goal).toBe(2050);
    click("Save");
    await waitFor(async () => expect((await settings())!.kcal_goal).toBe(2275));
    expect(((await db.meta.get("food:goal_answer"))!.value as { used: number }).used).toBe(2275);
  });

  it("after a capped step says when it checks again instead of asking for more", async () => {
    await log(21, 10, 1700);
    render(<FoodDay />);
    await card();
    click("Use 1,950");
    await waitFor(async () => expect((await settings())!.kcal_goal).toBe(1950));
    expect(await editGoal()).toHaveTextContent("Lift checks again two weeks after you changed it.");
  });

  it("says the log does not add up instead of suggesting too little", async () => {
    await log();
    await db.meals.toCollection().modify((m) => {
      m.ingredients[0].per100.kcal = 110;
    });
    render(<FoodDay />);
    const c = await editGoal();
    expect(c).toHaveTextContent("Your log does not add up yet");
    expect(within(c).queryByRole("button")).toBeNull();
  });
});

describe("a very low goal", () => {
  it("warns about a typed one but still lets it be saved", async () => {
    await log(1, 1);
    render(<FoodDay />);
    await editGoal();
    expect(screen.queryByText(/is very low/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Calories a day" }), { target: { value: "1000" } });
    expect(screen.getByText(/Under 1,500 calories a day is very low/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("says when the worked-out one was raised", async () => {
    await log(1, 1, null);
    await db.measurements.update("w0", { value: 40 });
    await db.measurements.update("h", { value: 140 });
    await saveFoodSettings({ activity: "sedentary" });
    render(<FoodDay />);
    await editGoal();
    expect(screen.getByRole("textbox", { name: "Calories a day" })).toHaveValue("1500");
    expect(screen.getByText(/Raised to 1,500, the least Lift suggests/)).toBeInTheDocument();
  });
});

describe("weightText", () => {
  it("reads as a direction in the user's unit", () => {
    expect(weightText(-0.25, "kg")).toBe("down 0.25 kg a week");
    expect(weightText(0.5, "lb")).toBe("up 1.1 lb a week");
    expect(weightText(0.01, "kg")).toBe("steady");
  });
});
