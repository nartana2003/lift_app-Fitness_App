import { test, expect } from "@playwright/test";

// Profile: Body and Reminders use compact rows like Preferences, and the
// height, weight and reminder time still save and survive a reload.

test("height, weight and reminder time save in compact rows and persist", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: /^Body/ }).click();
  const height = page.getByLabel("Height (cm)");
  const weight = page.getByLabel("Weight (kg)");
  await height.fill("180");
  await height.blur();
  await weight.fill("80");
  await weight.blur();
  await expect(page.locator("p.font-semibold", { hasText: /^BMI$/ })).toBeVisible();
  await expect(page.getByText("· Healthy")).toBeVisible();
  expect(await height.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("8px");
  expect(await height.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
  expect((await height.boundingBox())!.height).toBeLessThan(44);
  const row = page.locator("label", { has: height });
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await row.locator("xpath=following-sibling::label").getByText("Weight").click();
  await expect(weight).toBeFocused();
  await row.getByText("Height").click();
  await expect(height).toBeFocused();

  await page.getByRole("button", { name: /^Reminders/ }).click();
  const time = page.getByLabel("Reminder time", { exact: true });
  await time.fill("07:45");
  const box = (await time.boundingBox())!;
  expect(box.height).toBeLessThan(40);
  expect(box.width).toBeLessThanOrEqual(96);
  expect((await page.locator("label", { has: time }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Body/ }).click();
  await expect(page.getByLabel("Height (cm)")).toHaveValue("180");
  await expect(page.getByLabel("Weight (kg)")).toHaveValue("80");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByLabel("Reminder time", { exact: true })).toHaveValue("07:45");
});
