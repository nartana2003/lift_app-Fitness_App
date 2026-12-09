import { test, expect } from "@playwright/test";
import { seedReminders } from "./reminders-helpers";

// REM-02: Profile > Reminders suggests the usual workout start time once there
// are at least 5 workouts. A fresh browser has no workouts, so no suggestion is
// shown and the saved reminder time is left alone. Local only, no AI, no push.

test("no smart time suggestion without workout history; reminder time still editable", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await seedReminders(page, { days: [3], time: "18:00", snoozeMin: 60, dayTimes: {} });
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByText("Next reminder: ")).toBeVisible();
  await expect(page.getByText("Rest alerts ping this phone when rest ends with Lift closed. Reminders follow the days you plan in Weekly Plan.")).toBeVisible();
  await expect(page.getByLabel("Reminder time")).toHaveValue("18:00");
  await expect(page.getByText(/You usually start around/)).toHaveCount(0);
  await expect(page.getByText("Suggested", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "About suggested times" })).toHaveCount(0);

  await page.getByLabel("Reminder time").fill("07:30");
  await expect(page.getByLabel("Reminder time")).toHaveValue("07:30");
  await expect(page.getByRole("switch", { name: "Rest timer alerts" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "You're behind nudge" })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Smart reminders" })).toHaveCount(0);
});
