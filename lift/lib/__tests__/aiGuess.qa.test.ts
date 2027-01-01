// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, createElement, Fragment } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// QA for meals.ai_guess (migration 0015): whatever the user changes, before or after
// logging, the AI's first answer stays as it was; new meals made from a meal carry
// none; offline, a server without the column, backups and hostile values.

type Row = Record<string, unknown>;
const server = vi.hoisted(() => {
  const state = {
    on: false,
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    noGuess: false,
  };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const noColumn = { code: "42703", message: "column meals.ai_guess does not exist" };
  type Q = { gt?: string; ids?: string[]; limit: number };
  const query = (name: string, columns: string, q: Q): Record<string, unknown> => ({
    eq: () => query(name, columns, q),
    gte: () => query(name, columns, q),
    order: () => query(name, columns, q),
    gt: (_c: string, v: string) => query(name, columns, { ...q, gt: v }),
    in: (_c: string, ids: string[]) => query(name, columns, { ...q, ids }),
    limit: (n: number) => query(name, columns, { ...q, limit: Math.min(n, q.limit) }),
    then: async (ok: (v: unknown) => unknown) => {
      if (state.noGuess && name === "meals" && columns.includes("ai_guess")) return ok({ data: null, error: noColumn });
      const rows = [...table(name).values()]
        .filter((r) => (!q.gt || String(r.id) > q.gt) && (!q.ids || q.ids.includes(r.id as string)))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, q.limit)
        .map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : structuredClone(r)));
      return ok({ data: rows, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: (columns: string) => query(name, columns, { limit: 1000 }),
      upsert: async (row: Record<string, unknown>) => {
        if (state.noGuess && name === "meals" && "ai_guess" in row) return { error: { code: "PGRST204", message: "Could not find the 'ai_guess' column of 'meals' in the schema cache" }, status: 400 };
        const k = String(name === "food_settings" ? row.user_id : row.id);
        const cur = table(name).get(k);
        // The food_log_keep_later trigger; columns left out of an upsert keep their value.
        if (!cur || Date.parse(row.updated_at as string) > Date.parse(cur.updated_at as string)) table(name).set(k, { ...cur, ...JSON.parse(JSON.stringify(row)) });
        return { error: null, status: 201 };
      },
      delete: () => ({ eq: async () => ({ error: null, status: 204 }) }),
    }),
  };
  return { state, table, client };
});

vi.mock("@/lib/supabase/configured", () => ({
  get supabaseConfigured() {
    return server.state.on;
  },
}));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => server.client }));
const FILE = vi.hoisted(() => ({
  attribution: [],
  foods: [
    { id: "afcd:dal", name: "Dal", per100: { kcal: 100 } },
    { id: "afcd:rice", name: "Rice, white, boiled", per100: { kcal: 130 } },
    { id: "afcd:naan", name: "Naan", per100: { kcal: 300 } },
  ],
}));
vi.mock("@/lib/food/load", () => ({ loadFoods: async () => FILE }));
vi.mock("@/lib/profile", () => ({
  loadProfileStatus: async () => ({ profile: { gender: "", birth_date: "" }, reliable: true }),
  saveProfile: vi.fn(async () => true),
  emptyProfile: () => ({ name: "", email: "", phone: "", gender: "", birth_date: "" }),
}));
vi.mock("@/lib/offline/mealPhotoSync", async (original) => ({ ...(await original<object>()), syncMealPhotos: vi.fn(async () => {}) }));

const { db } = await import("@/lib/offline/db");
const sync = await import("@/lib/offline/sync");
const owner = await import("@/lib/offline/owner");
const log = await import("@/lib/food/log");
const remote = await import("@/lib/offline/remote");
const { ingredientsFrom } = await import("@/lib/food/ask");
const { exportBackup, importBackup, parseBackup, serializeBackup } = await import("@/lib/dataExport");
const { FoodDay } = await import("@/components/food/FoodDay");
const { ConfirmDialogHost } = await import("@/components/ConfirmDialog");

const UID = server.state.uid;
const DAY = "2026-12-24";
const T = (h: number) => new Date(`2026-12-24T0${h}:00:00.000Z`);
const dal = { food_id: "afcd:dal", name: "Dal", grams: 200, unit: "g", amount: 200, rough: true, per100: { kcal: 100 } };
const rice = { ...dal, food_id: "afcd:rice", name: "Rice, white, boiled", per100: { kcal: 130 } };
const guess = { ingredients: [dal, rice], missing: [{ name: "Poi", grams: 80 }] };
const photoMeal = { date: DAY, eaten_at: T(1).toISOString(), name: "Dinner", serves: 1, source: "photo" as const, ingredients: [dal, rice] };

const net = vi.spyOn(navigator, "onLine", "get");
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await sync.flush();
    await idle();
  }
};
const clear = () => Promise.all(db.tables.map((t) => t.clear()));
const freshDevice = async () => {
  await clear();
  await db.meta.put({ key: owner.OWNER_KEY, value: UID });
};

const fetched = vi.fn();
const item = (name: string, food_id: string | null, o: object = {}) => ({ name, food_id, item: null, grams: 200, rough: true, ...o });
const answer = (items: unknown[]) => fetched.mockResolvedValueOnce(new Response(JSON.stringify({ items }), { status: 200 }));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const stored = async () => (await db.meals.toArray()).filter((m) => !m.deleted_at);
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

beforeEach(async () => {
  server.state.on = false;
  server.state.noGuess = false;
  net.mockReturnValue(true);
  await act(settle);
  server.state.tables.clear();
  await freshDevice();
  await db.meta.put({ key: "food:setup_closed", value: true });
  fetched.mockReset();
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function show() {
  render(createElement(Fragment, null, createElement(FoodDay), createElement(ConfirmDialogHost)));
  await screen.findByText("Log your first meal");
}
async function say(text: string) {
  click("Log food");
  click("Say it");
  fireEvent.change(screen.getByRole("textbox", { name: "What did you eat?" }), { target: { value: text } });
  click("Send");
}
async function sayDinner() {
  answer([item("dal", "afcd:dal"), item("rice", "afcd:rice"), item("poi", null, { grams: 80 })]);
  await say("dal, rice and poi");
  await screen.findByRole("dialog", { name: "Check and log" });
}
const fixWith = (text: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "What needs fixing?" }), { target: { value: text } });
  click("Send");
};
async function addNaan() {
  click("Add more");
  fireEvent.change(await screen.findByRole("searchbox", { name: "Search foods" }), { target: { value: "naan" } });
  fireEvent.click(await screen.findByRole("button", { name: /^Naan/ }));
  click("Done");
}
const shown = (list: { name: string; grams: number }[]) => list.map((i) => [i.name, i.grams]);
const FIRST = [["Dal", 200], ["Rice, white, boiled", 200]];

describe("changes made by hand before logging", () => {
  it("renaming, serves, removing and adding foods leave the guess as the AI answered", async () => {
    await show();
    await sayDinner();
    fireEvent.change(screen.getByRole("textbox", { name: "Meal name" }), { target: { value: "Mine" } });
    click("More serves");
    fireEvent.click(screen.getByRole("button", { name: /^Rice/ }));
    click("Remove ingredient");
    fireEvent.click(screen.getByRole("button", { name: /^Dal/ }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "333" } });
    click("Done");
    await addNaan();
    click("Log it");
    await closed();
    const [meal] = await stored();
    expect(meal.name).toBe("Mine");
    expect(meal.serves).toBe(1.5);
    expect(shown(meal.ingredients)).toEqual([["Dal", 333], ["Naan", 100]]);
    expect(shown(meal.ai_guess!.ingredients)).toEqual(FIRST);
    expect(meal.ai_guess!.missing).toEqual([{ name: "poi", grams: 80 }]);
  });

  it("two rounds of Fix it keep the first answer, not the first correction", async () => {
    await show();
    await sayDinner();
    for (const grams of [300, 400]) {
      click("Fix it");
      answer([item("dal", null, { item: 0, grams, rough: false })]);
      fixWith(`${grams} g of dal only`);
      await screen.findByRole("button", { name: new RegExp(`^Dal.*${grams} g`) });
    }
    click("Log it");
    await closed();
    const [meal] = await stored();
    expect(shown(meal.ingredients)).toEqual([["Dal", 400]]);
    expect(shown(meal.ai_guess!.ingredients)).toEqual(FIRST);
    expect(meal.ai_guess!.missing).toEqual([{ name: "poi", grams: 80 }]);
  });

  it("a guess that was thrown away does not stick to the next meal", async () => {
    await show();
    await sayDinner();
    click("Back");
    click("Discard");
    await closed();
    click("Log food");
    click("Food database");
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search foods" }), { target: { value: "naan" } });
    fireEvent.click(await screen.findByRole("button", { name: /^Naan/ }));
    click("Done");
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Log it");
    await closed();
    const all = await stored();
    expect(all).toHaveLength(1);
    expect(all[0]).not.toHaveProperty("ai_guess");
  });
});

describe("changes made after logging, and meals made from a meal", () => {
  it("opening, adding a food, copying one food, duplicating and deleting keep one guess only", async () => {
    await show();
    await sayDinner();
    click("Log it");
    await closed();
    const [first] = await stored();

    fireEvent.click(await screen.findByRole("button", { name: /^Dal and Rice/ }));
    await addNaan();
    fireEvent.click(await screen.findByRole("button", { name: /^Naan/ }));
    // A food of a logged meal: copy it alone to today.
    click("More options");
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy to day" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Copy to day" })).getByRole("button", { name: "Copy" }));
    await waitFor(async () => expect(await stored()).toHaveLength(2));
    click("Back");
    click("Save");
    await closed();

    fireEvent.click((await screen.findAllByRole("button", { name: "Meal options" }))[0]);
    // Whichever card is first, duplicate the one the AI guessed.
    click("Close menu");
    const card = (await screen.findAllByRole("button", { name: "Meal options" })).find((b) => document.getElementById(b.getAttribute("aria-describedby")!)!.textContent!.includes("Dal"))!;
    fireEvent.click(card);
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Duplicate meal" })).getByRole("button", { name: "Duplicate" }));
    await waitFor(async () => expect(await stored()).toHaveLength(3));

    const all = await stored();
    expect(all.filter((m) => m.ai_guess).map((m) => m.id)).toEqual([first.id]);
    const original = all.find((m) => m.id === first.id)!;
    expect(original.ingredients).toHaveLength(3);
    expect(original.ai_guess).toEqual(first.ai_guess);
  });

  it("Fix it on a logged food, changing it and then splitting it in two, keeps the first answer", async () => {
    await show();
    answer([item("dal", "afcd:dal")]);
    await say("dal");
    await screen.findByRole("dialog", { name: "Check and log" });
    click("Log it");
    await closed();

    fireEvent.click(await screen.findByRole("button", { name: /^Dal/ }));
    click("Fix it");
    answer([item("dal", null, { item: 0, grams: 350, rough: false })]);
    fixWith("350 g");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "What needs fixing?" })).toBeNull());
    click("Save");
    await closed();
    expect(shown((await stored())[0].ingredients)).toEqual([["Dal", 350]]);

    fireEvent.click(await screen.findByRole("button", { name: /^Dal/ }));
    click("Fix it");
    answer([item("dal", null, { item: 0, grams: 100 }), item("naan", "afcd:naan", { grams: 90 })]);
    fixWith("it was 100 g of dal and a naan");
    await screen.findByRole("dialog", { name: "Edit meal" });
    click("Save");
    await closed();
    const [meal] = await stored();
    expect(shown(meal.ingredients)).toEqual([["Dal", 100], ["Naan", 90]]);
    expect(shown(meal.ai_guess!.ingredients)).toEqual([["Dal", 200]]);
    expect(meal.ai_guess!.missing).toEqual([]);
  });

  it("saveMeal never makes up a guess, and delete then save again keeps the one there was", async () => {
    const plain = await log.saveMeal({ ...photoMeal, source: "search" }, T(1));
    expect(await log.saveMeal({ ...plain, name: "x" }, T(2))).not.toHaveProperty("ai_guess");
    const m = await log.saveMeal({ ...photoMeal, ai_guess: guess }, T(1));
    await log.deleteMeal(m.id, T(2));
    const back = await log.saveMeal({ ...photoMeal, id: m.id, ingredients: [] }, T(3));
    expect(back.ai_guess).toEqual(guess);
    expect(back.deleted_at).toBeNull();
  });
});

describe("offline and a server without the column", () => {
  it("offline log, edits and delete arrive with the guess as first answered", async () => {
    server.state.on = true;
    net.mockReturnValue(false);
    const m = await log.saveMeal({ ...photoMeal, ai_guess: guess }, T(1));
    await log.saveMeal({ ...photoMeal, id: m.id, ingredients: [{ ...dal, grams: 10 }] }, T(2));
    await log.deleteMeal(m.id, T(3));
    net.mockReturnValue(true);
    await settle();
    expect(server.table("meals").get(m.id)).toMatchObject({ ai_guess: guess, ingredients: [{ grams: 10 }], deleted_at: expect.any(String) });
  });

  it("held meals do not block the workout pull, and every later meal change arrives after the migration", async () => {
    server.state.on = true;
    const plain = await log.saveMeal({ ...photoMeal, source: "search" }, T(1));
    await settle();
    server.state.noGuess = true;
    const m = await log.saveMeal({ ...photoMeal, ai_guess: guess }, T(1));
    await log.deleteMeal(plain.id, T(2));
    await settle();
    server.table("workouts").set("w1", { id: "00000000-0000-4000-8000-000000000001", started_at: new Date().toISOString(), ended_at: null, notes: null, routine_id: null });
    await sync.pull();
    expect(await db.workouts.count()).toBe(1);
    // A pull meanwhile must not bring the held delete back to life.
    await sync.pullFood();
    expect((await db.meals.get(plain.id))!.deleted_at).not.toBeNull();
    server.state.noGuess = false;
    await settle();
    expect(await sync.pendingCount()).toBe(0);
    expect(server.table("meals").get(m.id)).toMatchObject({ ai_guess: guess });
    expect(server.table("meals").get(plain.id)).toMatchObject({ deleted_at: expect.any(String) });
  });
});

describe("backups and hostile values", () => {
  it("a restored backup on a new device sends the guess to the server", async () => {
    const m = await log.saveMeal({ ...photoMeal, ai_guess: guess }, T(1));
    const parsed = parseBackup(serializeBackup(await exportBackup()));
    if (!parsed.ok) throw new Error(parsed.error);
    await act(settle);
    await freshDevice();
    server.state.on = true;
    await importBackup(parsed.backup);
    await settle();
    expect(server.table("meals").get(m.id)).toMatchObject({ ai_guess: guess });
  });

  it.each([
    ["NaN grams", { ingredients: [{ ...dal, grams: NaN }], missing: [] }],
    ["endless grams of a missing food", { ingredients: [], missing: [{ name: "a", grams: Infinity }] }],
    ["a name of only control characters", { ingredients: [], missing: [{ name: "\u0000\u0001", grams: 1 }] }],
    ["a number", 7],
  ])("%s loses the guess, not the meal", async (_n, ai_guess) => {
    const m = await log.saveMeal({ ...photoMeal, ai_guess: ai_guess as never }, T(1));
    expect(m.ingredients).toHaveLength(2);
    expect(m).not.toHaveProperty("ai_guess");
  });

  it("strips what Postgres cannot store and unknown keys inside the guess", () => {
    const row = { ...photoMeal, id: "00000000-0000-4000-8000-000000000001", updated_at: T(1).toISOString(), deleted_at: null };
    const got = remote.mealFromRemote({ ...row, ai_guess: { ingredients: [{ ...dal, name: "D\u0000al\ud800", junk: 1 }], missing: [{ name: "x".repeat(900), grams: 0, junk: 1 }] } })!;
    expect(got.ai_guess!.ingredients[0]).toEqual({ ...dal, name: "D al" });
    expect(got.ai_guess!.missing).toEqual([{ name: "x".repeat(200), grams: 0 }]);
  });

  it("an answer with very long or zero-gram missing foods is still stored as a guess", async () => {
    const found = ingredientsFrom([item("dal", "afcd:dal"), item("y".repeat(500), null, { grams: 0 })] as never, FILE.foods as never, [], []);
    const m = await log.saveMeal({ ...photoMeal, ai_guess: found }, T(1));
    expect(m.ai_guess!.missing).toEqual([{ name: "y".repeat(200), grams: 0 }]);
    expect(m.ai_guess!.ingredients).toHaveLength(1);
  });
});
