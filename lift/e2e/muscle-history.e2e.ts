import { test, expect } from "@playwright/test";

// Weekly goals card on Progress: tapping a muscle opens a read-only sheet with its sets per
// week against the goal, the same ranges as the other charts and each week's start and end date.
test("a muscle row opens its weekly history sheet", async ({ page }) => {
  // A Wednesday: the current week is Mon 12 to Sun 18 Oct 2026.
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00"));
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("Tap a muscle to see past weeks")).toBeVisible();
  await page.getByRole("button", { name: "Chest history" }).click();

  const sheet = page.getByRole("dialog", { name: "Chest history" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(/^Sets per week · goal \d/)).toBeVisible();
  // This week's bar and the latest completed week both carry their dates.
  await expect(sheet.getByRole("button", { name: /^12-18 Oct: 0 sets/ })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^5-11 Oct: \d+ sets/ })).toBeVisible();
  await expect(sheet.getByTestId("muscle-readout")).toContainText("12-18 Oct");
  // Opens on 1 month: five weekly bars, the key, and no week list under the chart.
  await expect(sheet.getByRole("button", { name: /sets/ })).toHaveCount(5);
  await expect(sheet.getByLabel("Key")).toBeVisible();
  await expect(sheet.getByRole("list")).toHaveCount(0);

  const range = sheet.getByRole("combobox", { name: "Range" });
  await expect(range).toHaveValue("1m");
  await expect(range.locator("option")).toHaveText(["1 Month", "3 Months", "6 Months", "1 Year"]);
  await range.selectOption("3m");
  await expect(sheet.getByRole("button", { name: /sets/ })).toHaveCount(13);

  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
});
