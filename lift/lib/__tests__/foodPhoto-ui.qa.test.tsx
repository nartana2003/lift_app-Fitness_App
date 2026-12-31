// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { FoodDay } from "@/components/food/FoodDay";
import type { FoodFile } from "@/lib/food/types";
import { db } from "@/lib/offline/db";

// QA: photo and words logging with slow answers, double taps and corrections.
const FILE: FoodFile = {
  attribution: [],
  foods: [
    { id: "afcd:dal", name: "Dal", per100: { kcal: 100 } },
    { id: "afcd:rice", name: "Rice, white, boiled", per100: { kcal: 130 } },
  ],
};
vi.mock("@/lib/food/load", () => ({ loadFoods: async () => FILE }));
vi.mock("@/lib/profile", () => ({
  loadProfileStatus: async () => ({ profile: { gender: "", birth_date: "" }, reliable: true }),
  saveProfile: vi.fn(async () => true),
  emptyProfile: () => ({ name: "", email: "", phone: "", gender: "", birth_date: "" }),
}));
vi.mock("@/lib/exerciseMedia", async (original) => ({ ...(await original<object>()), shrinkPhoto: async () => "data:image/jpeg;base64,QUJD" }));

const fetched = vi.fn();
const item = (name: string, food_id: string | null, o: object = {}) => ({ name, food_id, item: null, grams: 200, rough: true, ...o });
const response = (items: unknown[]) => new Response(JSON.stringify({ items }), { status: 200 });
const answer = (items: unknown[]) => fetched.mockResolvedValueOnce(response(items));
/** An answer that arrives when the test says so. */
function slow() {
  let send!: (items: unknown[]) => Promise<void>;
  fetched.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        send = async (items) => {
          await act(async () => {
            resolve(response(items));
            await new Promise((r) => setTimeout(r, 50));
          });
        };
      }),
  );
  return (items: unknown[]) => send(items);
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const stored = async () => (await db.meals.toArray()).filter((m) => !m.deleted_at);
const pick = (el: HTMLElement) => fireEvent.change(el, { target: { files: [new File(["x"], "meal.jpg", { type: "image/jpeg" })] } });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: "food:setup_closed", value: true });
  fetched.mockReset();
  vi.stubGlobal("fetch", fetched);
  URL.createObjectURL = vi.fn(() => "blob:meal");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

async function show() {
  render(
    <>
      <FoodDay />
      <ConfirmDialogHost />
    </>,
  );
  await screen.findByText("Log your first meal");
}
function ask(label: string, text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value: text } });
  click("Send");
}
async function sayMeal(items: unknown[]) {
  answer(items);
  click("Log food");
  click("Say it");
  ask("What did you eat?", "lunch");
  return screen.findByRole("dialog", { name: "Check and log" });
}

describe("leaving while the answer is on its way", () => {
  it("Back from the photo screen: the late answer opens nothing", async () => {
    await show();
    const send = slow();
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    click("Back");
    await send([item("dal", "afcd:dal")]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Back from Say it: the late answer opens nothing", async () => {
    await show();
    const send = slow();
    click("Log food");
    click("Say it");
    ask("What did you eat?", "dal");
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    click("Back");
    await send([item("dal", "afcd:dal")]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closing Fix it: the late answer does not change the meal", async () => {
    await show();
    await sayMeal([item("dal", "afcd:dal")]);
    const send = slow();
    click("Fix it");
    ask("What needs fixing?", "add rice");
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(2));
    click("Close");
    await send([item("rice", "afcd:rice")]);
    expect(screen.getByRole("button", { name: /^Dal200 g/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Rice/ })).toBeNull();
  });
});

describe("double taps", () => {
  it("Log it twice stores one meal with one photo", async () => {
    await show();
    answer([item("dal", "afcd:dal")]);
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    const check = await screen.findByRole("dialog", { name: "Check and log" });
    const log = within(check).getByRole("button", { name: "Log it" });
    fireEvent.click(log);
    fireEvent.click(log);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await stored()).toHaveLength(1);
    expect(await db.meal_photos.count()).toBe(1);
  });

  it("Enter twice asks once", async () => {
    await show();
    slow();
    click("Log food");
    click("Say it");
    const box = screen.getByRole("textbox", { name: "What did you eat?" });
    fireEvent.change(box, { target: { value: "dal" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.keyDown(box, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 30));
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});

describe("the not-counted warning", () => {
  it("goes once a correction has replaced the food that was not found", async () => {
    await show();
    await sayMeal([item("dal", "afcd:dal"), item("poi", null)]);
    expect(screen.getByText(/not counted: poi/)).toBeInTheDocument();
    answer([item("dal", null, { item: 0 }), item("rice", "afcd:rice")]);
    click("Fix it");
    ask("What needs fixing?", "it was rice, not poi");
    await screen.findByRole("button", { name: /^Rice, white/ });
    expect(screen.queryByText(/not counted: poi/)).toBeNull();
  });

  it("does not follow into the next meal", async () => {
    await show();
    await sayMeal([item("dal", "afcd:dal"), item("poi", null)]);
    click("Log it");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: /^Dal/ }));
    expect(screen.queryByText(/not counted/)).toBeNull();
  });
});
