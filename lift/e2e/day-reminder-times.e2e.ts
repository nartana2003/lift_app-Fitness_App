import { test, expect, type Page } from "@playwright/test";
import { seedReminders } from "./reminders-helpers";

// Issue 37: each gym day can have its own reminder time. Wednesday 06:00 and
// Thursday 17:00, with the default time kept for every other day. Local only
// (Dexie): blank Supabase, no notifications, so the Weekly Plan time line stays
// hidden here (it needs notifications on; that case is in
// components/planner/__tests__/DayReminderTime.test.tsx).

async function openReminders(page: Page) {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  const header = page.getByRole("button", { name: /^Reminders/ });
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
  await expect(page.getByText("Rest alerts ping this phone when rest ends with Lift closed. Reminders follow the days you plan in Weekly Plan.")).toBeVisible();
}

test("Wednesday 06:00 and Thursday 17:00 are kept apart from the default and survive a reload", async ({ page }) => {
  await openReminders(page);
  await expect(page.getByRole("button", { name: /^Time for each day/ })).toHaveCount(0);

  await seedReminders(page, { days: [3, 4], time: "18:00", snoozeMin: 60, dayTimes: {} });
  await openReminders(page);
  await page.getByLabel("Reminder time", { exact: true }).fill("18:30");

  await page.getByRole("button", { name: /^Time for each day/ }).click();
  await expect(page.getByLabel("Time on Wed")).toHaveValue("18:30");
  await expect(page.getByLabel("Time on Fri")).toHaveCount(0);
  await page.getByLabel("Time on Wed").fill("06:00");
  await page.getByLabel("Time on Thu").fill("17:00");
  // Both times are saved (each day shows its Default button) before the reload.
  await expect(page.getByRole("button", { name: "Default" })).toHaveCount(2);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  // The section opens by itself because days have their own time.
  await expect(page.getByLabel("Time on Wed")).toHaveValue("06:00");
  await expect(page.getByLabel("Time on Thu")).toHaveValue("17:00");
  await expect(page.getByLabel("Reminder time", { exact: true })).toHaveValue("18:30");
  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toHaveCount(0);
  await expect(page.getByText("Next reminder: ")).toBeVisible();
});

test("Default puts a day back on the default time and changing the default moves only those days", async ({ page }) => {
  await openReminders(page);
  await seedReminders(page, { days: [3, 4], time: "18:00", snoozeMin: 60, dayTimes: {} });
  await openReminders(page);
  await page.getByRole("button", { name: /^Time for each day/ }).click();
  await page.getByLabel("Time on Wed").fill("06:00");
  await page.getByLabel("Time on Thu").fill("17:00");
  // Each day's Default button shows once its own time is saved. Clicking before Thu's shows hits Wed's.
  await expect(page.getByRole("button", { name: "Default" })).toHaveCount(2);

  await page.getByRole("button", { name: "Default" }).last().click();
  await expect(page.getByLabel("Time on Thu")).toHaveValue("18:00");
  await expect(page.getByLabel("Time on Wed")).toHaveValue("06:00");

  await page.getByLabel("Reminder time", { exact: true }).fill("19:00");
  await expect(page.getByLabel("Time on Thu")).toHaveValue("19:00");
  await expect(page.getByLabel("Time on Wed")).toHaveValue("06:00");
});

test("there are no gym day chips, and stored days with their own time are kept", async ({ page }) => {
  await openReminders(page);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await seedReminders(page, { days: [3], time: "18:00", snoozeMin: 60, dayTimes: { 3: "06:00" } });
  await openReminders(page);
  await expect(page.getByLabel("Time on Wed")).toHaveValue("06:00");
  await expect(page.getByRole("checkbox")).toHaveCount(0);
});

test("Weekly Plan: a marked day's panel has no reminder line while notifications are off, and still works", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const first = page.getByRole("button", { name: /not a gym day, tap to mark$/ }).first();
  await expect(first).toBeVisible();
  const day = await first.getAttribute("data-day");
  await first.click();
  await expect(page.locator(`button[data-day="${day}"]`)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Remove from plan" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Reminder/ })).toHaveCount(0);
  await expect(page.getByLabel("Reminder time for this day")).toHaveCount(0);
});
