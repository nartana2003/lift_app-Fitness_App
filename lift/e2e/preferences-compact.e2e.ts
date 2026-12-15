import { test, expect } from "@playwright/test";

// Profile > Preferences: segmented controls and switches change and persist across a reload.

test("every preference changes and survives a reload", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Preferences/ }).click();

  await page.getByRole("radio", { name: "Pounds (lb)" }).click();
  await page.getByRole("radio", { name: "Sunday" }).click();
  await page.getByRole("radio", { name: "Dark" }).click();
  // Effort rating is off by default.
  await expect(page.getByRole("switch", { name: "Rate effort after each set" })).toHaveAttribute("aria-checked", "false");
  await page.getByRole("switch", { name: "Workout suggestions" }).click();
  await page.getByRole("switch", { name: "Rate effort after each set" }).click();
  await page.getByRole("combobox").selectOption("150");
  await expect(page.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  // Wait until the last write (rest timer) is stored before reloading.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise((resolve) => {
            const open = indexedDB.open("lift");
            open.onsuccess = () => {
              const get = open.result.transaction("meta").objectStore("meta").get("default_rest_sec");
              get.onsuccess = () => (open.result.close(), resolve(get.result?.value));
            };
          }),
      ),
    )
    .toBe(150);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Preferences/ }).click();

  await expect(page.getByRole("radio", { name: "Pounds (lb)" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Sunday" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("switch", { name: "Workout suggestions" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("switch", { name: "Rate effort after each set" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("combobox")).toHaveValue("150");

  // Targets stay at least 44px tall even though the visual control is small.
  const seg = await page.getByRole("radio", { name: "Sunday" }).evaluate((el) => {
    const r = getComputedStyle(el, "::before");
    return parseFloat(r.height);
  });
  expect(seg).toBeGreaterThanOrEqual(44);
  const sw = await page.getByRole("switch", { name: "Workout suggestions" }).evaluate((el) => parseFloat(getComputedStyle(el, "::before").height));
  expect(sw).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
