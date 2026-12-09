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
  // 80 kg at 180 cm: BMI 24.7, Healthy, dot at 48.5% of the bar.
  await expect(page.getByTestId("bmi-block")).toContainText("24.7");
  await expect(page.getByTestId("bmi-block")).toContainText("· Healthy");
  await expect(page.getByTestId("bmi-dot")).toHaveAttribute("style", /left: 48\.5%/);
  expect(await height.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
  // Height and weight sit side by side, same width, unit inside the field.
  const hBox = (await page.getByTestId("body-height").boundingBox())!;
  const wBox = (await page.getByTestId("body-weight").boundingBox())!;
  expect(Math.abs(hBox.y - wBox.y)).toBeLessThan(2);
  expect(Math.abs(hBox.width - wBox.width)).toBeLessThan(2);
  expect(wBox.x).toBeGreaterThan(hBox.x + hBox.width - 1);
  const field = page.locator("span.flex", { has: height });
  expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(field).toContainText("cm");
  await page.getByTestId("body-weight").getByText("Weight", { exact: true }).click();
  await expect(weight).toBeFocused();
  await page.getByTestId("body-height").getByText("Height", { exact: true }).click();
  await expect(height).toBeFocused();
  // Clearing the weight hides the bar and shows a dash.
  await weight.fill("");
  await expect(page.getByTestId("bmi-bar")).toHaveCount(0);
  await expect(page.getByTestId("bmi-block")).toContainText("—");
  await weight.fill("80");
  await weight.blur();
  await expect(page.getByTestId("bmi-bar")).toBeVisible();
  await expect(page.getByText("Changing weight adds an entry to Progress, Measurements.")).toBeVisible();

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
