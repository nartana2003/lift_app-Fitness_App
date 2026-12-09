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

test("hint leads the usual start by 30 minutes, Use sets the time, Gym days are gone", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await seedWorkouts(page, 5, 18, 14);
  await page.getByRole("button", { name: /^Reminders/ }).click();

  await expect(page.getByText("Reminders follow the days you plan in Weekly Plan.")).toBeVisible();
  await expect(page.getByText("Gym days", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByText(/You usually start around/)).toContainText("6:14 pm");
  await expect(page.getByLabel("Reminder time")).toHaveValue("18:00");

  const pill = page.getByRole("button", { name: "Use 5:44 pm" });
  const pillBox = (await pill.boundingBox())!;
  expect(pillBox.height).toBeLessThan(40);
  expect(pillBox.height).toBeGreaterThanOrEqual(28);
  // Same width and right edge as the Reminder time field.
  const fieldBox = (await page.getByLabel("Reminder time").boundingBox())!;
  expect(Math.abs(pillBox.width - fieldBox.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(pillBox.x + pillBox.width - (fieldBox.x + fieldBox.width))).toBeLessThanOrEqual(1);
  // The time and its am/pm never split across lines.
  const timeBox = (await page.getByText("6:14 pm", { exact: true }).boundingBox())!;
  expect(timeBox.height).toBeLessThan(20);
  // The hit area is a pseudo-element extending 6px above and below.
  expect(await pill.evaluate((el) => getComputedStyle(el, "::before").top)).toBe("-6px");
  await page.mouse.click(pillBox.x + pillBox.width / 2, pillBox.y - 4);
  await expect(page.getByText(/You usually start around/)).toHaveCount(0);
  await expect(page.getByLabel("Reminder time")).toHaveValue("17:44");
  await expect(page.getByText(/You usually start around/)).toHaveCount(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByLabel("Reminder time")).toHaveValue("17:44");

  // Switch row and the full width notifications button.
  await expect(page.getByRole("switch", { name: "Rest timer alerts" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "You're behind nudge" })).toHaveCount(0);
  const btn = page.getByRole("button", { name: "Enable notifications" });
  const box = await btn.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await btn.click();
  await expect(page.getByText("Push notifications are not set up yet.", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("no hint with fewer than 5 workouts", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await seedWorkouts(page, 4, 18, 14);
  await page.getByRole("button", { name: /^Reminders/ }).click();
  await expect(page.getByLabel("Reminder time")).toBeVisible();
  await expect(page.getByText(/You usually start around/)).toHaveCount(0);
});
