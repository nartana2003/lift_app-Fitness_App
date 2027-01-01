import { test, expect, type Page } from "@playwright/test";

// Food tab: search the food database, check and log, edit, copy and delete; the
// first-time setup and Edit goal, supplements, manual add and saved dishes.

async function openSetup(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("navigation").getByRole("link", { name: "Food" }).click();
  await expect(page).toHaveURL(/\/food$/);
  await expect(page.getByRole("dialog", { name: "Set up Food" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

async function openFood(page: Page) {
  await openSetup(page);
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Log your first meal")).toBeVisible();
}

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** The plus button, then Food database in its menu. */
async function openDatabase(page: Page) {
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("dialog", { name: "Log food" }).getByRole("button", { name: "Food database" }).click();
}

async function logTofu(page: Page) {
  await openDatabase(page);
  await page.getByRole("searchbox", { name: "Search foods" }).fill("tofu");
  await page.getByRole("button", { name: /tofu/i }).first().click();
  await page.getByRole("textbox", { name: "Amount" }).fill("200");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog", { name: "Check and log" })).toBeVisible();
  await page.getByRole("textbox", { name: "Meal name" }).fill("Tofu lunch");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("log an apple by the piece, without weighing it", async ({ page }) => {
  await openFood(page);
  await openDatabase(page);
  await page.getByRole("searchbox", { name: "Search foods" }).fill("pink lady");
  await page.getByRole("button", { name: /Apple, pink lady/ }).click();
  await page.getByRole("group", { name: "Measurement" }).getByRole("button", { name: "Piece" }).click();
  await page.getByRole("textbox", { name: "Amount" }).fill("2");
  await page.getByRole("button", { name: "Done" }).click();
  // Two of 138 g at 58 kcal per 100 g.
  await expect(page.getByRole("dialog", { name: "Check and log" })).toContainText("2 pieces, calories 160 kcal");
  expect(await noSidewaysScroll(page)).toBe(true);
});

test("log a searched food, edit it, copy it and delete it", async ({ page }) => {
  await openFood(page);
  await expect(page.getByRole("navigation").getByRole("link")).toHaveCount(6);
  expect(await noSidewaysScroll(page)).toBe(true);

  await logTofu(page);
  const logged = page.getByRole("button", { name: /Tofu lunch/ });
  await expect(logged).toHaveCount(1);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(logged).toHaveCount(1);

  await logged.click();
  // The only food of a meal opens by itself.
  const food = page.getByRole("dialog", { name: "Edit ingredient" });
  await food.getByRole("textbox", { name: "Amount per serve" }).fill("300");
  await food.getByRole("textbox", { name: "Name" }).fill("Market tofu");
  await food.getByRole("button", { name: "More serves" }).click();
  expect(await noSidewaysScroll(page)).toBe(true);
  await food.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  // Renaming the only food renames the meal.
  const renamed = page.getByRole("button", { name: /Market tofu/ });
  await renamed.click();
  await expect(food.getByText("450 g in total")).toBeVisible();
  await food.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Copy to day" }).click();
  await page.getByRole("dialog", { name: "Copy to day" }).getByRole("button", { name: "Copy" }).click();
  await expect(food.getByRole("status").filter({ hasText: "Copied to today." })).toBeVisible();
  await food.getByRole("button", { name: "Back" }).click();
  await expect(renamed).toHaveCount(2);

  await renamed.first().click();
  await food.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(renamed).toHaveCount(1);
});

test("duplicate a meal from its card, to today and to another day, then delete one", async ({ page }) => {
  await openFood(page);
  await logTofu(page);
  const cards = page.getByRole("button", { name: /Tofu lunch/ });
  const dots = page.getByRole("button", { name: "Meal options" });
  const sheet = page.getByRole("dialog", { name: "Duplicate meal" });

  await dots.click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  expect(await noSidewaysScroll(page)).toBe(true);
  await sheet.getByRole("button", { name: "Duplicate" }).click();
  await expect(page.getByText("Copied to today.")).toBeVisible();
  await expect(cards).toHaveCount(2);

  await dots.last().click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  const day = sheet.getByLabel("Day");
  const [y, m, d] = (await day.inputValue()).split("-").map(Number);
  await day.fill(new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10));
  await sheet.getByRole("button", { name: "Duplicate" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Copied to" })).toBeVisible();
  await expect(cards).toHaveCount(2);

  await dots.last().click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(cards).toHaveCount(1);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(cards).toHaveCount(1);
  await page.getByRole("group", { name: "Days" }).getByRole("button").nth(-2).click();
  await expect(cards).toHaveCount(1);
});

test("logs offline once the app has loaded, to a past day too", async ({ page, context }) => {
  await openFood(page);
  await context.setOffline(true);
  const days = page.getByRole("group", { name: "Days" }).getByRole("button");
  await days.nth(-2).click();
  await logTofu(page);
  await expect(page.getByRole("button", { name: /Tofu lunch/ })).toHaveCount(1);
  await days.last().click();
  await expect(page.getByRole("button", { name: /Tofu lunch/ })).toHaveCount(0);
  await expect(page.getByText("Nothing logged")).toBeVisible();
  await context.setOffline(false);
});

test("the food data credit is reachable, and the screens fit a desktop window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFood(page);
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("button", { name: "Food database" }).click();
  await page.getByRole("button", { name: "About the food data" }).click();
  await expect(page.getByText(/Australian Food Composition Database/)).toBeVisible();
  expect(await noSidewaysScroll(page)).toBe(true);
});

test("set up, change the goal and count a supplement", async ({ page }) => {
  await openSetup(page);
  await page.getByRole("textbox", { name: "Weight" }).fill("70");
  await page.getByRole("textbox", { name: "Height" }).fill("175");
  await page.getByRole("combobox", { name: "Sex" }).selectOption("male");
  await page.getByLabel("Birth date").fill("1996-01-01");
  await expect(page.getByRole("textbox", { name: "Protein a day" })).toHaveValue("112");
  await expect(page.getByRole("textbox", { name: "Calories a day" })).not.toHaveValue("");
  expect(await noSidewaysScroll(page)).toBe(true);
  await page.getByRole("button", { name: "Start logging" }).click();
  await expect(page.getByText("Calories left")).toBeVisible();

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Calories left")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Edit goal" }).click();
  await expect(page.getByText("Resting energy")).toBeVisible();
  await page.getByRole("textbox", { name: "Calories a day" }).fill("2000");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("2,000", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Edit goal" }).click();
  await page.getByRole("button", { name: "Vitamins and minerals" }).click();
  const choose = page.getByRole("dialog", { name: "What to track" });
  await expect(choose).toContainText("13 of 13 on");
  await choose.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Supplements" }).click();
  await page.getByRole("button", { name: "Add supplement" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Iron tablet");
  await page.getByRole("textbox", { name: "Iron, mg" }).fill("5");
  await page.getByRole("dialog", { name: "Add supplement" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("switch", { name: "Iron tablet" })).toBeChecked();
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Vitamins and minerals" }).click();
  await expect(page.getByRole("dialog", { name: "Vitamins and minerals" }).getByRole("listitem").first()).toContainText("5Ironof 8 mg");
});

test("add a food by hand, build a dish and log a serve in one tap", async ({ page }) => {
  await openFood(page);
  await openDatabase(page);
  await page.getByRole("button", { name: "Manual add" }).click();
  await page.getByRole("textbox", { name: "Food name" }).fill("Roti");
  await page.getByRole("textbox", { name: "Calories" }).fill("106");
  await page.getByRole("textbox", { name: "Weight, g" }).fill("40");
  await page.getByRole("button", { name: "Save and log" }).click();
  await expect(page.getByRole("button", { name: /Roti/ })).toHaveCount(1);

  await openDatabase(page);
  await page.getByRole("button", { name: "New dish" }).click();
  await page.getByRole("textbox", { name: "Dish name" }).fill("Tofu curry");
  await page.getByRole("textbox", { name: "Serves it makes" }).fill("4");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByRole("searchbox", { name: "Search foods" }).fill("tofu");
  await page.getByRole("button", { name: /tofu/i }).first().click();
  await page.getByRole("textbox", { name: "Amount" }).fill("400");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Save dish" }).click();
  await expect(page.getByRole("tab", { name: "Saved foods" })).toHaveAttribute("aria-selected", "true");
  expect(await noSidewaysScroll(page)).toBe(true);
  await page.getByRole("button", { name: "Log 1 serve of Tofu curry" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: /Tofu curry/ })).toHaveCount(1);
  await openDatabase(page);
  await page.getByRole("tab", { name: "My foods" }).click();
  // The logged meal behind the screen is also called Roti.
  await expect(page.getByRole("dialog", { name: "Food database" }).getByRole("button", { name: /^Roti/ })).toBeVisible();
});
