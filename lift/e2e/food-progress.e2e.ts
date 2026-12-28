import { test, expect, type Page } from "@playwright/test";

// Progress > Food: the 7-day calories, the nutrient list and choosing what to track.

async function logTofu(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("navigation").getByRole("link", { name: "Food" }).click();
  await expect(page.getByRole("dialog", { name: "Set up Food" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("dialog", { name: "Log food" }).getByRole("button", { name: "Food database" }).click();
  await page.getByRole("searchbox", { name: "Search foods" }).fill("tofu");
  await page.getByRole("button", { name: /tofu/i }).first().click();
  await page.getByRole("textbox", { name: "Amount" }).fill("200");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("textbox", { name: "Meal name" }).fill("Tofu lunch");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("the Food sub-tab shows the week and saves what to track", async ({ page }) => {
  await page.goto("/progress?tab=food");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("No food logged in the last 7 days")).toBeVisible();

  await logTofu(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Food", exact: true }).click();
  await expect(page).toHaveURL(/tab=food/);
  await expect(page.getByText("kcal a day")).toBeVisible();
  await expect(page.getByRole("img", { name: /Calories a day for the last 7 days/ })).toBeVisible();
  await page.getByRole("button", { name: "Protein" }).click();
  await expect(page.getByRole("img", { name: /Protein a day/ })).toBeVisible();
  // No sex or birth date in a fresh profile, so no daily targets yet.
  await expect(page.getByRole("link", { name: "Add your sex and birth date in Profile" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole("button", { name: "Choose" }).click();
  const choose = page.getByRole("dialog", { name: "What to track" });
  await expect(choose).toContainText("13 of 13 on");
  await choose.getByRole("switch", { name: "Iron" }).click();
  await expect(choose).toContainText("12 of 13 on");
  await choose.getByRole("button", { name: "Done" }).click();

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Choose" }).click();
  await expect(page.getByRole("dialog", { name: "What to track" })).toContainText("12 of 13 on");
  await expect(page.getByRole("switch", { name: "Iron" })).toHaveAttribute("aria-checked", "false");
});
