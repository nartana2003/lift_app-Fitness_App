// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { FoodDay } from "@/components/food/FoodDay";
import { MSG_NO_FOOD, MSG_UNAVAILABLE } from "@/lib/food/ask";
import { duplicateOf, repeatDraft } from "@/lib/food/day";
import { deleteMeal, photoMealId, saveMeal, type MealInput } from "@/lib/food/log";
import type { FoodFile } from "@/lib/food/types";
import { db } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";
import type { Recognition } from "@/lib/speech";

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
const shrinkPhoto = vi.hoisted(() => vi.fn());
vi.mock("@/lib/exerciseMedia", async (original) => ({ ...(await original<object>()), shrinkPhoto }));

const syncMealPhotos = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/offline/mealPhotoSync", async (original) => ({ ...(await original<object>()), syncMealPhotos }));

const fetched = vi.fn();
const item = (name: string, food_id: string | null, o: object = {}) => ({ name, food_id, item: null, grams: 200, rough: true, ...o });
const answer = (items: unknown[], status = 200) => fetched.mockResolvedValueOnce(new Response(JSON.stringify({ items }), { status }));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const stored = async () => (await db.meals.toArray()).filter((m) => !m.deleted_at);
const pick = (el: HTMLElement) => fireEvent.change(el, { target: { files: [new File(["x"], "meal.jpg", { type: "image/jpeg" })] } });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: "food:setup_closed", value: true });
  fetched.mockReset();
  syncMealPhotos.mockClear();
  vi.stubGlobal("fetch", fetched);
  shrinkPhoto.mockReset().mockResolvedValue("data:image/jpeg;base64,QUJD");
  URL.createObjectURL = vi.fn(() => "blob:meal");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
});

async function show() {
  render(
    <>
      <FoodDay />
      <ConfirmDialogHost />
    </>,
  );
  await screen.findByText("Log your first meal");
}
async function say(text: string) {
  click("Log food");
  click("Say it");
  const box = screen.getByRole("textbox", { name: "What did you eat?" });
  fireEvent.change(box, { target: { value: text } });
  click("Send");
}

/** Logs a meal by words, then opens it from the list: one food opens by itself. */
async function openLogged(items: unknown[]) {
  answer(items);
  await say("dal");
  await screen.findByRole("dialog", { name: "Check and log" });
  click("Log it");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(await screen.findByRole("button", { name: /^Dal/ }));
}
const fixWith = (text: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "What needs fixing?" }), { target: { value: text } });
  click("Send");
};

describe("a logged meal", () => {
  it("is corrected by Fix it on the meal, stored on Save", async () => {
    await show();
    await openLogged([item("dal", "afcd:dal"), item("rice", "afcd:rice")]);
    click("Fix it");
    answer([item("dal", null, { item: 0 }), item("rice", null, { item: 1, grams: 90 })]);
    fixWith("90 g of rice");
    await screen.findByRole("button", { name: /^Rice, white.*90 g/ });
    expect((await stored())[0].ingredients[1].grams).toBe(200);
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await stored())[0]).toMatchObject({ name: "Dal and Rice", ingredients: [{ name: "Dal" }, { name: "Rice, white, boiled", grams: 90 }] });
  });

  it("is corrected one food at a time, shown first and stored on Save", async () => {
    await show();
    await openLogged([item("dal", "afcd:dal")]);
    click("Fix it");
    answer([], 502);
    fixWith("300 g");
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
    answer([item("dal", null, { item: 0, grams: 300, rough: false })]);
    fixWith("300 g");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "What needs fixing?" })).toBeNull());
    expect(JSON.parse(fetched.mock.calls.at(-1)![1].body).current).toEqual([{ name: "Dal", grams: 200 }]);
    expect(screen.getByRole("textbox", { name: "Amount per serve" })).toHaveValue("300");
    expect((await stored())[0].ingredients[0].grams).toBe(200);
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit ingredient" })).toBeNull());
    expect((await stored())[0].ingredients[0].grams).toBe(300);
  });

  it("goes back to the meal when a fix on one food gives two", async () => {
    await show();
    await openLogged([item("dal", "afcd:dal")]);
    click("Fix it");
    answer([item("rice", "afcd:rice"), item("poi", null)]);
    fixWith("it was rice and poi");
    const edit = await screen.findByRole("dialog", { name: "Edit meal" });
    expect(within(edit).getByRole("button", { name: /^Rice, white/ })).toBeInTheDocument();
    expect(within(edit).getByText(/not counted: poi/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Edit ingredient" })).toBeNull();
    expect((await stored())[0].ingredients[0].name).toBe("Dal");
  });

  it("takes a photo from a food's menu, once", async () => {
    await show();
    await openLogged([item("dal", "afcd:dal")]);
    const [{ id }] = await stored();
    const menu = () => within(screen.getByRole("menu"));
    const openMenu = async () => {
      click("More options");
      return menu().findByLabelText("Add photo");
    };
    shrinkPhoto.mockRejectedValueOnce(new Error("decode"));
    pick(await openMenu());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not add that photo");
    pick(await openMenu());
    expect(await screen.findByText("Photo added to the meal.")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(await db.meal_photos.get(id)).toBeDefined();
    expect(syncMealPhotos).toHaveBeenCalled();
    click("More options");
    await waitFor(() => expect(menu().queryByLabelText("Add photo")).toBeNull());
    expect(menu().getByRole("menuitem", { name: "Add more" })).toHaveFocus();
  });
});

describe("the photo of a saved food logged again", () => {
  const meal = (o: object) => ({ name: "Trail mix", serves: 1, ingredients: [{ food_id: "afcd:dal", name: "Dal", grams: 50, unit: "g", amount: 50, rough: false, per100: { kcal: 100 } }], ...o }) as MealInput;
  const at = (day: string) => ({ date: day, eaten_at: `${day}T03:00:00.000Z` });
  const blob = new Blob(["x"], { type: "image/jpeg" });

  it("is the latest earlier one of the same name", async () => {
    const old = await saveMeal(meal({ ...at("2026-01-01"), source: "photo" }), undefined, blob);
    const last = await saveMeal(meal({ ...at("2026-01-02"), source: "photo", name: "trail mix " }), undefined, blob);
    const other = await saveMeal(meal({ ...at("2026-01-03"), source: "photo", name: "Soup" }), undefined, blob);
    const again = await saveMeal(meal({ ...at("2026-01-04"), source: "saved" }));
    const later = await saveMeal(meal({ ...at("2026-01-05"), source: "photo" }), undefined, blob);
    expect(await photoMealId(again.id)).toBe(last.id);
    // A meal with its own photo keeps it.
    for (const m of [old, other, later]) expect(await photoMealId(m.id)).toBe(m.id);
    await deleteMeal(last.id);
    expect(await photoMealId(again.id)).toBe(old.id);
    await saveMeal(again, undefined, blob);
    expect(await photoMealId(again.id)).toBe(again.id);
  });

  it("finds a photo that is only on the server, and leaves other foods alone", async () => {
    const far = await saveMeal(meal({ ...at("2026-01-01"), source: "photo", photo_path: "u/far.jpg" }));
    const again = await saveMeal(meal({ ...at("2026-01-02"), source: "saved" }));
    const searched = await saveMeal(meal({ ...at("2026-01-02"), source: "search" }));
    expect(await photoMealId(again.id)).toBe(far.id);
    expect(await photoMealId(searched.id)).toBe(searched.id);
    expect(await photoMealId("gone")).toBe("gone");
  });

  it("shows in the logged list", async () => {
    await saveMeal(meal({ ...at("2026-01-01"), source: "photo" }), undefined, blob);
    await saveMeal(meal({ date: dayKey(new Date()), eaten_at: new Date().toISOString(), source: "saved" }));
    render(<FoodDay />);
    const row = await screen.findByRole("button", { name: /^Trail mix/ });
    await waitFor(() => expect(row.querySelector("img")).not.toBeNull());
  });
});

describe("the AI's first guess", () => {
  const guessed = { ingredients: [{ name: "Dal", grams: 200 }, { name: "Rice, white, boiled", grams: 200 }], missing: [] };

  it("is stored as it was before Fix it, and a later edit leaves it alone", async () => {
    await show();
    answer([item("dal", "afcd:dal"), item("rice", "afcd:rice")]);
    await say("dal and rice");
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Fix it");
    answer([item("dal", null, { item: 0, grams: 300, rough: false })]);
    fixWith("no rice, 300 g of dal");
    await screen.findByRole("button", { name: /^Dal.*300 g/ });
    click("Log it");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await stored())[0]).toMatchObject({ ingredients: [{ grams: 300 }], ai_guess: guessed });

    fireEvent.click(await screen.findByRole("button", { name: /^Dal/ }));
    fireEvent.change(await screen.findByLabelText("Amount per serve"), { target: { value: "250" } });
    click("Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [meal] = await stored();
    expect(meal).toMatchObject({ ingredients: [{ grams: 250 }], ai_guess: guessed });
    expect(meal.ai_guess!.ingredients).toHaveLength(2);
  });

  it("is not copied to a duplicate, which the AI did not guess again", async () => {
    await show();
    answer([item("dal", "afcd:dal")]);
    await say("dal");
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Log it");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [meal] = await stored();
    await saveMeal(duplicateOf(meal, meal.date, meal.date));
    const all = await stored();
    expect(all).toHaveLength(2);
    expect(all.filter((m) => m.ai_guess).map((m) => m.id)).toEqual([meal.id]);
    expect(repeatDraft(meal, meal.date)).not.toHaveProperty("ai_guess");
  });
});

describe("photo", () => {
  it("shows no image when the photo address is not a blob address", async () => {
    URL.createObjectURL = vi.fn(() => "https://example.com/x.jpg");
    answer([item("dal", "afcd:dal")]);
    await show();
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    const check = await screen.findByRole("dialog", { name: "Check and log" });
    expect(within(check).queryByRole("img", { name: "Your meal" })).toBeNull();
  });

  it("shows the foods to check, stores nothing before Log it, then keeps the photo with the meal", async () => {
    answer([item("dal", "afcd:dal"), item("poi", null)]);
    await show();
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    expect(screen.getByText("Looking at your photo")).toBeInTheDocument();
    const check = await screen.findByRole("dialog", { name: "Check and log" });
    expect(await within(check).findByRole("img", { name: "Your meal" })).toBeInTheDocument();
    expect(within(check).getByText(/rough guess/)).toBeInTheDocument();
    expect(within(check).getByText(/not counted: poi/)).toBeInTheDocument();
    expect(await db.meals.count()).toBe(0);
    expect(await db.meal_photos.count()).toBe(0);
    click("Log it");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [meal] = await stored();
    expect(meal).toMatchObject({ source: "photo", name: "Dal", photo_path: null, ingredients: [{ grams: 200, per100: { kcal: 100 } }] });
    expect(meal.ai_guess).toEqual({ ingredients: meal.ingredients, missing: [{ name: "poi", grams: 200 }] });
    expect(await db.meal_photos.get(meal.id)).toBeDefined();
    expect(syncMealPhotos).toHaveBeenCalledTimes(1);
    const row = await screen.findByRole("button", { name: /^Dal/ });
    await waitFor(() => expect(row.querySelector("img")).not.toBeNull());
    fireEvent.click(row);
    expect(await screen.findByRole("img", { name: "Your meal" })).toBeInTheDocument();
  });

  it("a discarded photo is not kept for the next meal", async () => {
    answer([item("dal", "afcd:dal")]);
    await show();
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Back");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    answer([item("dal", "afcd:dal")]);
    await say("dal");
    await screen.findByRole("dialog", { name: "Check and log" });
    expect(screen.queryByRole("img", { name: "Your meal" })).toBeNull();
    click("Log it");
    await waitFor(async () => expect(await stored()).toHaveLength(1));
    expect(await db.meal_photos.count()).toBe(0);
  });

  it("offers Retake, Say it and Food database when no food is found", async () => {
    answer([]);
    await show();
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    expect(await screen.findByRole("heading", { name: "No food found" })).toBeInTheDocument();
    const screenOf = () => within(screen.getByRole("dialog", { name: "Photo" }));
    expect(screenOf().getByRole("button", { name: "Say it" })).toBeInTheDocument();
    answer([item("dal", "afcd:dal")]);
    pick(screenOf().getByLabelText("Retake"));
    expect(await screen.findByRole("dialog", { name: "Check and log" })).toBeInTheDocument();
  });

  it("sends the same photo again after a failure, and search still opens without AI", async () => {
    answer([], 502);
    await show();
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    await screen.findByRole("heading", { name: "Could not check the photo" });
    answer([], 503);
    click("Try again");
    expect(await screen.findByText(MSG_UNAVAILABLE)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("dialog", { name: "Photo" })).getByRole("button", { name: "Food database" }));
    expect(screen.getByRole("searchbox", { name: "Search foods" })).toBeInTheDocument();
  });

  it("says when the file is not a picture it can read", async () => {
    shrinkPhoto.mockRejectedValueOnce(new Error("decode"));
    await show();
    click("Log food");
    pick(screen.getByLabelText("Photo"));
    expect(await screen.findByRole("heading", { name: "Could not read that photo" })).toBeInTheDocument();
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("Say it", () => {
  it("logs typed words from the plus menu", async () => {
    answer([item("dal", "afcd:dal"), item("rice", "afcd:rice", { grams: 158, rough: false })]);
    await show();
    click("Log food");
    fireEvent.click(within(screen.getByRole("dialog", { name: "Log food" })).getByRole("button", { name: "Say it" }));
    fireEvent.change(screen.getByRole("textbox", { name: "What did you eat?" }), { target: { value: "dal and rice, one bowl" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "What did you eat?" }), { key: "Enter" });
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Log it");
    await waitFor(async () => expect(await stored()).toMatchObject([{ source: "text", name: "Dal and Rice", ingredients: [{ rough: true }, { rough: false }] }]));
  });

  it("keeps the words when nothing was found", async () => {
    answer([]);
    await show();
    await say("hello");
    expect(await screen.findByRole("alert")).toHaveTextContent(MSG_NO_FOOD);
    expect(screen.getByRole("textbox", { name: "What did you eat?" })).toHaveValue("hello");
  });

  it("puts spoken words in the box to check before sending", async () => {
    let mic!: Recognition;
    class Fake {
      onend: (() => void) | null = null;
      constructor() {
        mic = this as unknown as Recognition;
      }
      start() {}
      stop() {
        this.onend?.();
      }
    }
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = Fake;
    await show();
    click("Log food");
    click("Say it");
    click("Speak");
    act(() => mic.onresult!({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "dal and rice" } }] }));
    expect(screen.getByRole("textbox", { name: "What did you eat?" })).toHaveValue("dal and rice");
    click("Stop listening");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("shows words as they are said, and ignores late ones once the user types", async () => {
    let mic!: Recognition;
    class Fake {
      onend: (() => void) | null = null;
      constructor() {
        mic = this as unknown as Recognition;
      }
      start() {}
      stop() {
        this.onend?.();
      }
    }
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = Fake;
    await show();
    click("Log food");
    click("Say it");
    click("Speak");
    expect(mic.interimResults).toBe(true);
    const box = screen.getByRole("textbox", { name: "What did you eat?" });
    for (const heard of ["dal", "dal and rice"]) {
      act(() => mic.onresult!({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: heard } }] }));
      expect(box).toHaveValue(heard);
    }
    fireEvent.change(box, { target: { value: "dal and roti" } });
    expect(mic.onresult).toBeNull();
    expect(box).toHaveValue("dal and roti");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("says when the microphone is blocked", async () => {
    let mic!: Recognition;
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = class {
      constructor() {
        mic = this as unknown as Recognition;
      }
      start() {}
      stop() {}
    };
    await show();
    click("Log food");
    click("Say it");
    click("Speak");
    act(() => {
      mic.onerror!({ error: "not-allowed" });
      mic.onend!();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Microphone access is blocked");
  });
});

describe("Fix it", () => {
  it("corrects the meal being checked, and leaves it alone when that fails", async () => {
    answer([item("dal", "afcd:dal"), item("rice", "afcd:rice")]);
    await show();
    await say("dal and rice");
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Fix it");
    const fix = async (text: string) => {
      fireEvent.change(screen.getByRole("textbox", { name: "What needs fixing?" }), { target: { value: text } });
      click("Send");
    };
    answer([], 502);
    await fix("no rice");
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.getByRole("button", { name: /^Rice, white/ })).toBeInTheDocument();
    answer([item("dal", null, { item: 0, grams: 300, rough: false })]);
    await fix("no rice, 300 g dal");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "What needs fixing?" })).toBeNull());
    expect(JSON.parse(fetched.mock.calls[2][1].body).current).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /^Rice, white/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Dal300 g, calories 300/ })).toBeInTheDocument();
    expect(await db.meals.count()).toBe(0);
  });

  it("keeps the not-counted note through a correction of another food", async () => {
    answer([item("dal", "afcd:dal"), item("poi", null)]);
    await show();
    await say("dal and poi");
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Fix it");
    answer([item("dal", null, { item: 0, grams: 300 }), item("poi", null, { item: 1 })]);
    fireEvent.change(screen.getByRole("textbox", { name: "What needs fixing?" }), { target: { value: "300 g dal" } });
    click("Send");
    await screen.findByRole("button", { name: /^Dal300 g/ });
    expect(screen.getByText(/not counted: poi/)).toBeInTheDocument();
  });

  it("moves focus into the menu and the sheet, and back when Escape closes them", async () => {
    answer([item("dal", "afcd:dal")]);
    await show();
    const plus = screen.getByRole("button", { name: "Log food" });
    plus.focus();
    fireEvent.click(plus);
    expect(screen.getByRole("dialog", { name: "Log food" })).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(plus).toHaveFocus();
    await say("dal");
    const fix = await screen.findByRole("button", { name: "Fix it" });
    fix.focus();
    fireEvent.click(fix);
    expect(screen.getByRole("textbox", { name: "What needs fixing?" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(fix).toHaveFocus();
  });
});
