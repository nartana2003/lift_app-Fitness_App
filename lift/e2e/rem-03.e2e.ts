import { test, expect } from "@playwright/test";

// REM-03: the "behind on weekly goal" nudge switch is under Profile > Reminders,
// and the notification's Skip today / Snooze buttons post to /api/push/action.
// The "Smart reminders" switch was removed. The e2e server has no Supabase
// service-role key, so the action route answers 503 unavailable and the cron
// route stays locked (401).

test("behind nudge switch is in Profile > Reminders and can be toggled; no Smart reminders switch", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();

  const behind = page.getByRole("switch", { name: "You're behind nudge" });
  await expect(behind).toBeVisible();
  await expect(page.getByText("On Thursday, if any muscle is short of its weekly set target")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Smart reminders" })).toHaveCount(0);
  await expect(page.getByText("Smart reminders")).toHaveCount(0);

  await expect(behind).toHaveAttribute("aria-checked", "true");
  await behind.click();
  await expect(behind).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByRole("switch", { name: "You're behind nudge" })).toHaveAttribute("aria-checked", "false");
});

test("settings saved with the old smart key still load without the switch", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  // Write settings the way an older build saved them, straight into Dexie meta.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("lift");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("meta", "readwrite");
          tx.objectStore("meta").put({ key: "reminders", value: { days: [3], time: "06:30", behindNudge: false, smart: true, snoozeMin: 60 } });
          tx.oncomplete = () => (open.result.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByLabel("Reminder time")).toHaveValue("06:30");
  await expect(page.getByRole("checkbox", { name: "Wed" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("switch", { name: "You're behind nudge" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("switch", { name: "Smart reminders" })).toHaveCount(0);
});

test("Skip / Snooze action route is unavailable without the server keys", async ({ request }) => {
  const res = await request.post("/api/push/action", { data: { action: "skip", token: "x.y" } });
  expect(res.status()).toBe(503);
  expect(await res.json()).toEqual({ unavailable: true });
});

test("reminders cron route is locked without the cron secret", async ({ request }) => {
  const res = await request.get("/api/cron/reminders");
  expect(res.status()).toBe(401);
});
