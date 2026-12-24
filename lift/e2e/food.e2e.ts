import { test, expect, type Page } from "@playwright/test";

// Food tab: search the food database, check and log, edit, log again and delete.

async function openFood(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("navigation").getByRole("link", { name: "Food" }).click();
  await expect(page).toHaveURL(/\/food$/);
  await expect(page.getByText("Log your first meal")).toBeVisible();
  await page.waitForLoadState("networkidle");
}

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function logTofu(page: Page) {
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("searchbox", { name: "Search foods" }).fill("tofu");
  await page.getByRole("button", { name: /tofu/i }).first().click();
  await page.getByRole("textbox", { name: "Amount" }).fill("200");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog", { name: "Check and log" })).toBeVisible();
  await page.getByRole("textbox", { name: "Meal name" }).fill("Tofu lunch");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("log a searched food, edit it, log it again and delete it", async ({ page }) => {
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
  const edit = page.getByRole("dialog", { name: "Edit meal" });
  await edit.getByRole("button", { name: /tofu.*200 g/i }).click();
  await page.getByRole("textbox", { name: "Amount" }).fill("300");
  await page.getByRole("button", { name: "Done" }).click();
  await edit.getByRole("button", { name: "Save" }).click();
  await logged.click();
  await expect(edit.getByRole("button", { name: /tofu.*300 g/i })).toBeVisible();
  await edit.getByRole("button", { name: "Log again" }).click();
  await expect(logged).toHaveCount(2);

  await logged.first().click();
  await edit.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(logged).toHaveCount(1);
});

test("logs offline once the app has loaded, to a past day too", async ({ page, context }) => {
  await openFood(page);
  await context.setOffline(true);
  const days = page.getByRole("group", { name: "Days" }).getByRole("button");
  await days.nth(5).click();
  await logTofu(page);
  await expect(page.getByRole("button", { name: /Tofu lunch/ })).toHaveCount(1);
  await days.nth(6).click();
  await expect(page.getByRole("button", { name: /Tofu lunch/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Food database" })).toBeVisible();
  await context.setOffline(false);
});

test("the food data credit is reachable, and the screens fit a desktop window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFood(page);
  await page.getByRole("button", { name: "Food database" }).click();
  await page.getByRole("button", { name: "About the food data" }).click();
  await expect(page.getByText(/Australian Food Composition Database/)).toBeVisible();
  expect(await noSidewaysScroll(page)).toBe(true);
});
