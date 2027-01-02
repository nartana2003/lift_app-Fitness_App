// @vitest-environment jsdom
// Progress > Food: the 7-day calories and protein, the nutrient list and its detail sheet,
// and choosing what to track.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FoodTab } from "@/components/progress/FoodTab";
import { lastDays } from "@/lib/food/day";
import { saveFoodSettings, saveMeal } from "@/lib/food/log";
import { VITAMINS_AND_MINERALS } from "@/lib/food/types";
import { db, FOOD_SETTINGS_ID, type MealIngredient } from "@/lib/offline/db";
import { dayKey } from "@/lib/planner";

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: false }));
const profile = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/profile", () => ({
  loadProfileStatus: profile.load,
  saveProfile: vi.fn(),
  emptyProfile: () => ({ name: "", email: "", phone: "", gender: "", birth_date: "" }),
}));

const today = dayKey(new Date());
const [lastWeek, , sixAgo, , , , dayBefore, yesterday] = lastDays(today, 9);
const known = { name: "Sam", email: "", phone: "", gender: "male", birth_date: "1996-01-01" };
const oats = (grams: number): MealIngredient => ({
  food_id: "afcd:oats",
  name: "Oats, rolled",
  grams,
  unit: "g",
  amount: grams,
  rough: false,
  per100: { kcal: 100, protein: 5, iron: 0.4, zinc: 3 },
});
const log = (date: string, grams: number) =>
  saveMeal({ date, eaten_at: `${date}T08:00:00.000Z`, name: "Oats", serves: 1, source: "search", ingredients: [oats(grams)] });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  profile.load.mockReset().mockResolvedValue({ profile: known, reliable: true });
});

/** 2000 kcal and 100 g protein yesterday, 500 kcal and 25 g the day before, against goals of 2000 and 100. */
const week = async () => {
  await saveFoodSettings({ kcal_goal: 2000, protein_goal: 100 });
  await log(yesterday, 2000);
  await log(dayBefore, 500);
};

describe("Food sub-tab", () => {
  it("says so when nothing was logged in the last 7 days", async () => {
    render(<FoodTab />);
    expect(await screen.findByText("No food logged in the last 7 days")).toBeInTheDocument();
  });

  it("shows the average over logged days and how many were near the goal", async () => {
    await week();
    render(<FoodTab />);
    expect(await screen.findByText("1,250")).toBeInTheDocument();
    expect(screen.getByText("1 of 2 days near goal")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Calories a day" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Protein" }));
    expect(screen.getByText("63")).toBeInTheDocument();
    expect(screen.getByText("1 of 2 days near goal")).toBeInTheDocument();
  });

  it("leaves today out of the averages until it is over", async () => {
    await week();
    await log(sixAgo, 2000);
    await log(today, 300);
    render(<FoodTab />);
    // 2000, 500 and 2000: with today's 300 it would be 1,200.
    expect(await screen.findByText("1,500", { selector: "b" })).toBeInTheDocument();
    expect(screen.getByText("2 of 3 days near goal")).toBeInTheDocument();
    expect(screen.getByText(/Today counts once it is over/)).toBeInTheDocument();
  });

  it("shows today while it is the only day logged", async () => {
    await saveFoodSettings({ kcal_goal: 2000 });
    await log(today, 300);
    render(<FoodTab />);
    expect(await screen.findByText("300")).toBeInTheDocument();
    expect(screen.queryByText(/Today counts once it is over/)).toBeNull();
  });

  it("offers to set a goal when there is none", async () => {
    await log(today, 1000);
    render(<FoodTab />);
    expect(await screen.findByRole("button", { name: "Set a goal to see how near you are" })).toBeInTheDocument();
    expect(screen.queryByText(/days? near goal/)).toBeNull();
  });

  it("lists the nutrients under 75% of target as running low, and the rest as on track", async () => {
    await week();
    render(<FoodTab />);
    const low = (await screen.findByRole("heading", { name: "Running low" })).parentElement!.parentElement!;
    expect(within(low).getByRole("button", { name: "Iron, details" })).toHaveTextContent("5 / 8 mg");
    expect(within(low).queryByRole("button", { name: "Zinc, details" })).toBeNull();
    const ok = screen.getByRole("heading", { name: "On track" }).parentElement!;
    expect(within(ok).getByRole("button", { name: "Zinc, details" })).toHaveTextContent("38 / 14 mg");
    // A nutrient no food listed is not in the list at all.
    expect(screen.queryByRole("button", { name: "Copper, details" })).toBeNull();
  });

  it("does not call a nutrient low when foods that do not list it may explain it", async () => {
    await log(today, 1000);
    const bar: MealIngredient = { ...oats(500), food_id: "off:1", name: "Protein bar", per100: { kcal: 400, protein: 30 } };
    await saveMeal({ date: today, eaten_at: `${today}T10:00:00.000Z`, name: "Bar", serves: 1, source: "barcode", ingredients: [bar] });
    render(<FoodTab />);
    const group = (await screen.findByRole("heading", { name: "Not enough data" })).parentElement!;
    const row = within(group).getByRole("button", { name: "Iron, details" });
    expect(row).toHaveTextContent("at least 4 / 8 mg");
    expect(row).toHaveTextContent("1 food did not list iron");
    expect(screen.queryByRole("heading", { name: "Running low" })).toBeNull();
    expect(within(screen.getByRole("heading", { name: "On track" }).parentElement!).getByRole("button", { name: "Zinc, details" })).toBeInTheDocument();
    fireEvent.click(row);
    expect(screen.getByRole("dialog", { name: "Iron" })).toHaveTextContent("1 food did not list iron, so you may be getting more.");
  });

  it("opens a nutrient's detail with its sources", async () => {
    await week();
    render(<FoodTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Iron, details" }));
    const sheet = screen.getByRole("dialog", { name: "Iron" });
    expect(sheet).toHaveTextContent("Last 7 days");
    expect(within(sheet).getByRole("group", { name: "Iron a day" })).toHaveTextContent("Target8");
    expect(sheet).toHaveTextContent("5 mg a day, 63% of target");
    expect(sheet).toHaveTextContent("Most of yours came from");
    expect(sheet).toHaveTextContent("Oats");
    expect(sheet).toHaveTextContent("Foods high in it");
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for sex and birth date when there are no targets", async () => {
    profile.load.mockResolvedValue({ profile: { ...known, gender: "", birth_date: "" }, reliable: true });
    await week();
    render(<FoodTab />);
    expect(await screen.findByRole("link", { name: "Add your sex and birth date in Profile" })).toHaveAttribute("href", "/profile");
    expect(screen.queryByRole("heading", { name: "Running low" })).toBeNull();
  });

  it("stops listing a nutrient once it is switched off, and saves the choice", async () => {
    await week();
    render(<FoodTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose" }));
    const screenTrack = screen.getByRole("dialog", { name: "What to track" });
    expect(screenTrack).toHaveTextContent("13 of 13 on");
    fireEvent.click(within(screenTrack).getByRole("switch", { name: "Iron" }));
    await waitFor(async () => expect((await db.food_settings.get(FOOD_SETTINGS_ID))!.tracked).toEqual(VITAMINS_AND_MINERALS.filter((k) => k !== "iron")));
    await waitFor(() => expect(screenTrack).toHaveTextContent("12 of 13 on"));
    fireEvent.click(within(screenTrack).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Iron, details" })).toBeNull());
    expect(screen.getByRole("button", { name: "Zinc, details" })).toBeInTheDocument();
  });

  it("says when nothing is switched on", async () => {
    await week();
    await saveFoodSettings({ tracked: [] });
    render(<FoodTab />);
    expect(await screen.findByText("Nothing is switched on. Tap Choose to pick what to track.")).toBeInTheDocument();
  });

  it("names the goal on the chart and shows today beside the finished days", async () => {
    await week();
    await log(today, 300);
    render(<FoodTab />);
    const chart = await screen.findByRole("group", { name: "Calories a day" });
    expect(chart).toHaveTextContent("Goal2,000");
    expect(within(chart).getByRole("button", { name: "Today so far, 300" })).toHaveTextContent("Today");
    expect(within(chart).getAllByRole("button")).toHaveLength(7);
    expect(within(chart).getAllByRole("button", { name: /nothing logged/ })).toHaveLength(4);
  });

  it("shows a tapped day, then the average again", async () => {
    await week();
    await log(today, 300);
    render(<FoodTab />);
    fireEvent.click(await screen.findByRole("button", { name: /, 500$/ }));
    expect(screen.getByText("1,500 kcal under")).toBeInTheDocument();
    expect(screen.queryByText("1 of 2 days near goal")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /, 2,000$/ }));
    expect(screen.getByText("Near goal")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Today so far, 300" }));
    expect(screen.getByText("1,700 kcal left")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Today so far, 300" }));
    expect(screen.getByText("1 of 2 days near goal")).toBeInTheDocument();
  });

  it("goes back a week and says how the average changed", async () => {
    await week();
    await log(lastWeek, 1000);
    render(<FoodTab />);
    expect(await screen.findByText("Up 250 kcal from the week before")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Week after" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Week before" }));
    expect(screen.getByText("1,000", { selector: "b" })).toBeInTheDocument();
    expect(screen.queryByText("Today")).toBeNull();
    // Nothing was logged before that.
    expect(screen.getByRole("button", { name: "Week before" })).toBeDisabled();
    // The lists stay on the last 7 days.
    expect(screen.getByRole("button", { name: "Iron, details" })).toHaveTextContent("5 / 8 mg");
    fireEvent.click(screen.getByRole("button", { name: "Week after" }));
    expect(screen.getByText("1,250")).toBeInTheDocument();
  });

  it("does not compare a week that has only today in it", async () => {
    await log(today, 300);
    await log(lastWeek, 1000);
    render(<FoodTab />);
    expect(await screen.findByText("300", { selector: "b" })).toBeInTheDocument();
    expect(screen.queryByText(/from the week before/)).toBeNull();
  });

  it("splits calories into protein, carbs and fat, and says when some are not explained", async () => {
    const full: MealIngredient = { ...oats(100), per100: { kcal: 340, protein: 20, carbs: 30, fat: 15 } };
    const save = (date: string, i: MealIngredient) => saveMeal({ date, eaten_at: `${date}T08:00:00.000Z`, name: "Meal", serves: 1, source: "search", ingredients: [i] });
    await save(yesterday, full);
    const { unmount } = render(<FoodTab />);
    expect((await screen.findByText("Carbs")).parentElement).toHaveTextContent("30 g");
    expect(screen.queryByText(/The palest part/)).toBeNull();
    unmount();
    await save(dayBefore, { ...oats(100), per100: { kcal: 300 } });
    render(<FoodTab />);
    expect(await screen.findByText(/The palest part/)).toBeInTheDocument();
  });

  it("lists fibre, sugar and sodium, and opens each one", async () => {
    const soup: MealIngredient = { ...oats(100), name: "Soup, tomato", per100: { kcal: 100, fibre: 15, sugar: 12, sodium: 2500 } };
    await saveMeal({ date: yesterday, eaten_at: `${yesterday}T08:00:00.000Z`, name: "Soup", serves: 1, source: "search", ingredients: [soup] });
    render(<FoodTab />);
    expect(await screen.findByRole("heading", { name: "Fibre, sugar and sodium" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Fibre, details" })).toHaveTextContent("15 / 30 g"));
    expect(screen.getByRole("button", { name: "Sodium, details" })).toHaveTextContent("2,500 / 2,000 mg limit");
    expect(screen.getByRole("button", { name: "Sugar, details" })).toHaveTextContent("Sugar12 / 90 g limit");

    fireEvent.click(screen.getByRole("button", { name: "Sodium, details" }));
    const sodium = screen.getByRole("dialog", { name: "Sodium" });
    expect(sodium).toHaveTextContent("a day, 125% of limit");
    expect(sodium).toHaveTextContent("Under limit");
    fireEvent.click(within(sodium).getByRole("button", { name: /, 2,500$/ }));
    expect(sodium).not.toHaveTextContent("a day,");
    fireEvent.click(within(sodium).getByRole("button", { name: "Close" }));

    fireEvent.click(screen.getByRole("button", { name: "Sugar, details" }));
    const sugar = screen.getByRole("dialog", { name: "Sugar" });
    expect(sugar).toHaveTextContent("a day, 13% of limit");
    expect(sugar).toHaveTextContent("Under limit");
    expect(sugar).toHaveTextContent("This counts all sugar, with what is in fruit and milk.");
    expect(sugar).not.toHaveTextContent("Near target");
    expect(sugar).toHaveTextContent("Soup");
  });
});
