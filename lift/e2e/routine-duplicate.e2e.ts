import { test, expect } from "@playwright/test";

// Duplicate a routine from its three dots menu: the copy appears as "<name> (copy)"
// and the original is left as it was. No AI involved.
const NAME = "E2E DUP Push";

test("routine three dots menu: Duplicate makes a copy", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/exercises?view=routines");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "New routine" }).click();
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("Routine name (e.g. Push day)").fill(NAME);
  await page.getByRole("button", { name: "+ Add exercise" }).click();
  await page.getByPlaceholder("Search for exercises").fill("Pushups");
  await page.getByText("Pushups", { exact: true }).first().click();
  await page.getByRole("button", { name: "Add 1 exercise" }).click();
  await page.getByRole("button", { name: "Create routine" }).click();
  await expect(page).toHaveURL(/\/exercises\?view=routines/);

  // Open the menu: Edit, Delete routine and Duplicate; no Cancel button.
  await page.getByRole("button", { name: `Options for ${NAME}` }).click();
  const sheet = page.getByRole("dialog", { name: `${NAME} options` });
  await expect(sheet.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Duplicate" }).click();
  await expect(sheet).toHaveCount(0);

  const copy = page.getByRole("listitem").filter({ hasText: `${NAME} (copy)` });
  await expect(copy).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: NAME })).toHaveCount(2);

  expect(errors).toEqual([]);
});
