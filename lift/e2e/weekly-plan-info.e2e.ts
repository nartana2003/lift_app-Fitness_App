import { test, expect } from "@playwright/test";

// The (i) next to "Weekly Plan" toggles a short explanation popover; no hover is needed.
test("Weekly Plan info opens, fits at 390px, and closes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const icon = page.getByRole("button", { name: "About Weekly Plan" });
  await expect(icon).toHaveAttribute("aria-expanded", "false");
  const box = await icon.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);

  await icon.click();
  await expect(icon).toHaveAttribute("aria-expanded", "true");
  const note = page.getByRole("note");
  await expect(note).toContainText("Plan your training by date. Tap a day to pick a routine and set a reminder, or drag a planned day to move it.");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const nb = await note.boundingBox();
  expect(nb!.x).toBeGreaterThanOrEqual(0);
  expect(nb!.x + nb!.width).toBeLessThanOrEqual(390);

  await page.getByRole("heading", { name: "Weekly Snapshot" }).click();
  await expect(note).toBeHidden();
  await icon.click();
  await expect(note).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(note).toBeHidden();
  await expect(icon).toBeFocused();
  await icon.click();
  await icon.click();
  await expect(note).toBeHidden();
});
