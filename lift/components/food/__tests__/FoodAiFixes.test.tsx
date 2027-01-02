// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FoodAiFixes } from "@/components/food/FoodAiFixes";
import { saveMeal } from "@/lib/food/log";
import { db, type MealIngredient } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
let allowed = true;
vi.mock("@/lib/useCoachAccess", () => ({ useCoachAccess: () => allowed }));

const ing = (name: string, grams: number): MealIngredient => ({ food_id: `f:${name}`, name, grams, unit: "g", amount: grams, rough: true, per100: {} });

beforeEach(async () => {
  allowed = true;
  await db.delete();
  await db.open();
});
afterEach(cleanup);

describe("FoodAiFixes", () => {
  it("shows what was changed this month", async () => {
    await saveMeal({
      date: dayKey(new Date()),
      eaten_at: new Date().toISOString(),
      name: "Curry",
      serves: 1,
      source: "text",
      ingredients: [ing("Roti", 45)],
      ai_guess: { ingredients: [ing("Naan", 90)], missing: [] },
    });
    render(<FoodAiFixes />);
    expect(await screen.findByText("AI said Naan")).toBeTruthy();
    expect(screen.getByText("of 1 AI meal fixed this month")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(push).toHaveBeenCalledWith("/profile");
  });

  it("says what will count when there is nothing yet", async () => {
    render(<FoodAiFixes />);
    expect(await screen.findByText("Meals you log by photo or by words will count here.")).toBeTruthy();
  });

  it("shows nothing to an account without access", () => {
    allowed = false;
    render(<FoodAiFixes />);
    expect(screen.getByText("This is not available on this account.")).toBeTruthy();
  });
});
