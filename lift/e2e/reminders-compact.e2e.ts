import { test, expect } from "@playwright/test";

// Profile > Reminders: compact layout, usual-start hint with a 30 minute lead,
// no Gym days chips. Local only (Dexie); push is unavailable in e2e.

async function seedWorkouts(page: import("@playwright/test").Page, n: number, h: number, m: number) {
  await page.evaluate(
    ({ n, h, m }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("lift");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("workouts", "readwrite");
          const now = new Date();
          for (let i = 0; i < n; i++) {
            const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i - 1, h, m);
            tx.objectStore("workouts").put({ id: `seed-${i}`, started_at: d.toISOString(), ended_at: null, notes: null, routine_id: null });
          }
          tx.oncomplete = () => (open.result.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
    { n, h, m },
  );
  await page.reload();
  await page.waitForLoadState("networkidle");
}

test("suggested chips lead the usual start by 30 minutes, tapping sets the time, info note explains", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await seedWorkouts(page, 5, 18, 14);
  await page.getByRole("button", { name: /^Reminders/ }).click();

  await expect(page.getByText("Gym days", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByText(/You usually start around/)).toHaveCount(0);
  await expect(page.getByLabel("Reminder time")).toHaveValue("18:00");
  await expect(page.getByText("Suggested", { exact: true })).toBeVisible();

  // The info button opens the note, outside tap closes it, Escape closes it and returns focus.
  const info = page.getByRole("button", { name: "About suggested times" });
  const infoBox = (await info.boundingBox())!;
  expect(infoBox.width).toBeGreaterThanOrEqual(44);
  expect(infoBox.height).toBeGreaterThanOrEqual(44);
  const before = (await page.getByRole("switch", { name: "Rest timer alerts" }).boundingBox())!;
  await info.click();
  await expect(page.getByRole("note")).toHaveText("You usually start around 6:14 pm. The suggestion is 30 minutes before that.");
  const after = (await page.getByRole("switch", { name: "Rest timer alerts" }).boundingBox())!;
  expect(after.y).toBe(before.y);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await expect(page.getByRole("note")).toHaveCount(0);
  await info.click();
  await expect(info).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect(info).toBeFocused();

  const chip = page.getByRole("button", { name: "5:44 pm", exact: true });
  const usualChip = page.getByRole("button", { name: "6:14 pm", exact: true });
  await expect(usualChip).toBeVisible();
  const chipBox = (await chip.boundingBox())!;
  expect(chipBox.height).toBeGreaterThanOrEqual(28);
  expect(chipBox.height).toBeLessThan(40);
  // A single line (height under 40 means no wrap) and a hit area reaching 44px.
  expect(await chip.evaluate((el) => getComputedStyle(el, "::before").top)).toBe("-8px");
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await chip.click();
  await expect(page.getByLabel("Reminder time")).toHaveValue("17:44");
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(usualChip).toHaveAttribute("aria-pressed", "false");
  await usualChip.click();
  await expect(page.getByLabel("Reminder time")).toHaveValue("18:14");
  await chip.click();
  await expect(page.getByLabel("Reminder time")).toHaveValue("17:44");

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByLabel("Reminder time")).toHaveValue("17:44");

  // Two switch rows replace the big button.
  await expect(page.getByRole("switch", { name: "Rest timer alerts" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "You're behind nudge" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Enable notifications" })).toHaveCount(0);
  const sw = page.getByRole("switch", { name: "Workout reminders" });
  // The switch is 24px tall with a pseudo-element hit area 10px above and below (44px).
  expect(await sw.evaluate((el) => getComputedStyle(el, "::before").top)).toBe("-10px");
  expect((await sw.boundingBox())!.height + 20).toBeGreaterThanOrEqual(44);
  await sw.click();
  await expect(page.getByText("Push notifications are not set up yet.", { exact: false })).toBeVisible();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("no hint with fewer than 5 workouts", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await seedWorkouts(page, 4, 18, 14);
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByLabel("Reminder time")).toBeVisible();
  await expect(page.getByText("Suggested", { exact: true })).toHaveCount(0);
});
