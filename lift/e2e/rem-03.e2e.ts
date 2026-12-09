import { test, expect } from "@playwright/test";

// REM-03: the notification's Skip today / Snooze buttons post to /api/push/action.
// The "Smart reminders" and "You're behind nudge" switches were removed. The e2e
// server has no Supabase service-role key, so the action route answers 503
// unavailable and the cron route stays locked (401).

test("Profile > Reminders has no behind nudge or Smart reminders switch; Rest timer alerts stays", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();

  await expect(page.getByRole("switch", { name: "Rest timer alerts" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "You're behind nudge" })).toHaveCount(0);
  await expect(page.getByText("Late in the week, if a muscle is short of its set target")).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Smart reminders" })).toHaveCount(0);
  await expect(page.getByText("Smart reminders")).toHaveCount(0);
});

test("settings saved with the old smart and behindNudge keys still load without the switches", async ({ page }) => {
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
  await expect(page.getByText("Plan a day in Weekly Plan to get reminders.")).toHaveCount(0);
  await expect(page.getByText("Next reminder: ")).toBeVisible();
  await expect(page.getByRole("switch", { name: "You're behind nudge" })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Smart reminders" })).toHaveCount(0);

  // Editing the time saves cleaned settings without the old keys.
  await page.getByLabel("Reminder time").fill("07:15");
  const saved = () =>
    page.evaluate(
      () =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const open = indexedDB.open("lift");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const get = open.result.transaction("meta").objectStore("meta").get("reminders");
            get.onsuccess = () => (open.result.close(), resolve(get.result?.value ?? {}));
            get.onerror = () => reject(get.error);
          };
        }),
    );
  await expect.poll(saved).toMatchObject({ days: [3], time: "07:15", snoozeMin: 60 });
  const keys = Object.keys(await saved());
  expect(keys).not.toContain("behindNudge");
  expect(keys).not.toContain("smart");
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
