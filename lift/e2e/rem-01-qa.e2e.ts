import { test, expect, type Page } from "@playwright/test";
import { seedReminders } from "./reminders-helpers";

// REM-01 QA: marked dates drive the Profile next reminder; unmarking restores
// the empty message; persists across reload; usual weekdays still work.

const errors = (page: Page) => {
  const list: string[] = [];
  page.on("pageerror", (e) => list.push(e.message));
  return list;
};

async function openReminders(page: Page) {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByText("Rest alerts ping this phone when rest ends with Lift closed. Reminders follow the days you plan in Weekly Plan.")).toBeVisible();
}

async function setTime(page: Page, t: string) {
  await openReminders(page);
  await page.getByLabel("Reminder time").fill(t);
  await expect(page.getByLabel("Reminder time")).toHaveValue(t);
}

test("mark, reload, unmark: next reminder appears, persists, then disappears", async ({ page }) => {
  const errs = errors(page);
  await setTime(page, "23:59");
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const first = page.getByRole("button", { name: /not a gym day, tap to mark$/ }).first();
  const day = await first.getAttribute("data-day");
  await first.click();
  await expect(page.locator(`button[data-day="${day}"]`)).toHaveAttribute("aria-pressed", "true");

  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: /^Reminders/ })).toContainText("Next: Today 11:59 pm");
  await openReminders(page);
  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toHaveCount(0);
  await expect(page.getByText("Next reminder: Today 11:59 pm")).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: /^Reminders/ })).toContainText("Next: Today 11:59 pm");
  await page.getByRole("button", { name: /^Reminders/ }).click();

  // Unmark on the strip.
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.locator(`button[data-day="${day}"]`).click();
  const remove = page.getByRole("button", { name: "Remove from plan" });
  if (await remove.isVisible().catch(() => false)) await remove.click();
  await expect(page.locator(`button[data-day="${day}"]`)).toHaveAttribute("aria-pressed", "false");

  await openReminders(page);
  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toBeVisible();
  await expect(page.getByText("Next:")).toHaveCount(0);
  expect(errs).toEqual([]);
});

test("a stored usual weekday alone gives a next reminder; gym day chips and their copy are gone", async ({ page }) => {
  const errs = errors(page);
  await openReminders(page);
  await expect(page.getByText("Optional usual days, reminded every week as well.")).toHaveCount(0);
  await expect(page.getByText("Gym days", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toBeVisible();
  await seedReminders(page, { days: [1], time: "18:00", snoozeMin: 60, dayTimes: {} });
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toHaveCount(0);
  await expect(page.getByText("Next reminder: ")).toBeVisible();
  expect(errs).toEqual([]);
});

test("marking two dates shows the earlier one; works offline at 390px without overflow", async ({ page, context }) => {
  // A Wednesday at noon, so the week has more than one date left to mark (on the last day of the week only today is).
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00"));
  const errs = errors(page);
  await setTime(page, "23:59");
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const buttons = page.getByRole("button", { name: /not a gym day, tap to mark$/ });
  const d1 = await buttons.nth(0).getAttribute("data-day");
  await buttons.nth(0).click();
  await expect(page.locator(`button[data-day="${d1}"]`)).toHaveAttribute("aria-pressed", "true");
  const d2 = await page.getByRole("button", { name: /not a gym day, tap to mark$/ }).first().getAttribute("data-day");
  await page.getByRole("button", { name: /not a gym day, tap to mark$/ }).first().click();
  await expect(page.locator(`button[data-day="${d2}"]`)).toHaveAttribute("aria-pressed", "true");
  expect(d1).not.toBe(d2);

  await context.setOffline(true);
  await page.getByRole("link", { name: /profile/i }).first().click();
  await expect(page.getByRole("button", { name: /^Reminders/ })).toContainText("Next: Today 11:59 pm");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByRole("button", { name: "Skip today" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Snooze/ })).toHaveCount(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
  await context.setOffline(false);
  // The fixed clock makes server-rendered date text differ from the client's (React hydration error #418),
  // as in week-01-qa.e2e.ts; the real-clock tests above still check hydration.
  expect(errs.filter((e) => !/Minified React error #418/.test(e))).toEqual([]);
});

test("wide viewport: reminder block renders with no horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openReminders(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
});
