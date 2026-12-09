import { test, expect } from "@playwright/test";
import { seedReminders } from "./reminders-helpers";

// FEAT-05: Reminders section in Profile. No Supabase and no push server in e2e,
// so "Enable notifications" shows the plain unavailable message while the
// schedule itself is saved on the device.

test("reminders section shows the next reminder for a stored usual day and explains push is unavailable", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");

  const header = page.getByRole("button", { name: /^Reminders/ });
  await expect(header).toBeVisible();
  await expect(header).toContainText("Off");
  await header.click();

  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await seedReminders(page, { days: [3], time: "18:00", snoozeMin: 60, dayTimes: {} });
  await expect(page.getByRole("button", { name: /^Reminders/ })).toContainText(/Next: (Today|Tomorrow|\w{3}) 6:00 pm/);
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toHaveCount(0);
  await expect(page.getByText("Next reminder: ")).toBeVisible();

  await page.getByRole("switch", { name: "Workout reminders" }).click();
  await expect(page.getByText("Push notifications are not set up yet.", { exact: false })).toBeVisible();
});
