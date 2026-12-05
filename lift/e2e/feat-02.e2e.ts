import { test, expect } from "@playwright/test";

// FEAT-02 skip statistics were removed from the This week / This month snapshot on Progress.
// Fresh browser context, no Supabase and no AI key. The snapshot still shows the body map,
// the comparison with the last period and muscles hit, for both week and month.

test("snapshot has no skipped workouts section and still renders the rest", async ({ page }) => {
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");

  await expect(page.getByRole("heading", { name: "This week" })).toBeVisible();
  await expect(page.getByText("Front", { exact: true })).toBeVisible();
  // The body map label is a paragraph; the Weekly goals card also has a "Back" muscle row.
  await expect(page.locator("p", { hasText: /^Back$/ })).toBeVisible();
  await expect(page.getByText("vs last week")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Muscles hit/ })).toBeVisible();
  await expect(page.getByText("Nothing logged this week yet.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Skipped workouts" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Skipped workouts" })).toHaveCount(0);
  await expect(page.getByText(/skipped or moved workouts/)).toHaveCount(0);

  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(page.getByRole("heading", { name: "This month" })).toBeVisible();
  await expect(page.getByText("vs last month")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Muscles hit/ })).toBeVisible();
  await expect(page.getByText("Nothing logged this month yet.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Skipped workouts" })).toHaveCount(0);
  await expect(page.getByText(/skipped or moved workouts/)).toHaveCount(0);
});
