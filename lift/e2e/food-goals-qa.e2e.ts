import { test, expect, type Page } from "@playwright/test";

// QA for calorie tracker step 2b: closing setup survives a reload, and supplements,
// typed goals and saved dishes work with no connection and are kept afterwards.

async function openSetup(page: Page) {
  await page.goto("/food");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("dialog", { name: "Set up Food" })).toBeVisible();
}

test("a closed setup stays closed after a reload", async ({ page }) => {
  await openSetup(page);
  await page.getByRole("dialog").getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Log your first meal")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a typed goal and a supplement set offline are kept", async ({ page, context }) => {
  await openSetup(page);
  await context.setOffline(true);
  await page.getByRole("textbox", { name: "Calories a day" }).fill("2,100");
  await page.getByRole("button", { name: "Start logging" }).dblclick();
  await expect(page.getByText("2,100", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Edit goal" }).click();
  await page.getByRole("button", { name: "Supplements" }).click();
  await page.getByRole("button", { name: "Add supplement" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Iron tablet");
  await page.getByRole("textbox", { name: "Iron, mg" }).fill("5");
  await page.getByRole("dialog", { name: "Add supplement" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("switch", { name: "Iron tablet" })).toBeChecked();

  await context.setOffline(false);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("2,100", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit goal" }).click();
  await page.getByRole("button", { name: "Supplements" }).click();
  await expect(page.getByRole("switch", { name: "Iron tablet" })).toHaveCount(1);
});
