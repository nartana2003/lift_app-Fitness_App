import { test, expect, type Page } from "@playwright/test";

// The in-app confirmation card that replaced the native confirm() popup:
// delete a live workout (Keep, Escape and a tap outside all keep it; Delete
// deletes it) and delete a finished workout from Home and from its detail screen.

test.use({ viewport: { width: 390, height: 844 } });

const put = (page: Page, store: string, rows: object[]) =>
  page.evaluate(
    ([s, r]) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("lift");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(s as string, "readwrite");
          for (const row of r as object[]) tx.objectStore(s as string).put(row);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    [store, rows] as const,
  );

async function seed(page: Page, store: string, rows: object[]) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await put(page, store, rows);
  await page.reload();
  await page.waitForLoadState("networkidle");
}

// A native popup would mean a site was missed: record it and fail the test.
let native: string[] = [];
test.beforeEach(({ page }) => {
  native = [];
  page.on("dialog", (d) => {
    native.push(d.message());
    void d.dismiss();
  });
});
test.afterEach(() => expect(native).toEqual([]));

test("live workout: Keep, Escape and a tap outside keep it; Delete deletes it", async ({ page }) => {
  await seed(page, "active", [
    { key: "active", id: "w1", started_at: new Date().toISOString(), routine_id: null, name: null, exercises: [] },
  ]);
  await page.getByRole("link", { name: "Workout in progress" }).click();
  await expect(page).toHaveURL(/\/workout$/);
  await page.waitForLoadState("networkidle");

  const trigger = page.getByRole("button", { name: "Delete workout" });
  const card = page.getByRole("alertdialog", { name: "Delete this workout?" });

  // Keep.
  await trigger.click();
  await expect(card).toBeVisible();
  await expect(card).toHaveAccessibleDescription("Nothing will be saved.");
  const keep = card.getByRole("button", { name: "Keep" });
  const del = card.getByRole("button", { name: "Delete" });
  await expect(keep).toBeFocused();
  await expect(del).toHaveClass(/text-bad/);
  // Card fits the 390px screen with room on both sides, buttons are 52px tall.
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThan(0);
  expect(box.x + box.width).toBeLessThan(390);
  expect(Math.round((await keep.boundingBox())!.height)).toBe(52);
  expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  // Tab stays inside the card.
  await page.keyboard.press("Tab");
  await expect(del).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(card).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(/\/workout$/);
  expect(await page.evaluate(() => document.body.style.overflow)).toBe("");

  // Escape.
  await trigger.click();
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(page).toHaveURL(/\/workout$/);

  // Tap outside the card.
  await trigger.click();
  await expect(card).toBeVisible();
  await page.mouse.click(195, 40);
  await expect(card).toHaveCount(0);
  await expect(page).toHaveURL(/\/workout$/);

  // Still in progress after a reload.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(trigger).toBeVisible();

  // Delete.
  await trigger.click();
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Workout in progress" })).toHaveCount(0);
});

test("history: Cancel keeps a workout, Delete removes it, from Home and from the detail screen", async ({ page }) => {
  const start = (daysAgo: number) => new Date(Date.now() - daysAgo * 864e5);
  const row = (id: string, notes: string, daysAgo: number) => ({
    id,
    started_at: start(daysAgo).toISOString(),
    ended_at: new Date(start(daysAgo).getTime() + 3e6).toISOString(),
    notes,
    routine_id: null,
  });
  await seed(page, "workouts", [row("h1", "Home delete", 1), row("h2", "Detail delete", 2)]);
  const card = page.getByRole("alertdialog", { name: "Delete this workout?" });

  // From the Home history card.
  const homeCard = page.getByRole("listitem").filter({ hasText: "Home delete" });
  await homeCard.getByRole("button", { name: "Workout options" }).click();
  await page.getByRole("button", { name: "Delete workout" }).click();
  await expect(card).toHaveAccessibleDescription("It is removed permanently from your history.");
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByText("Home delete")).toBeVisible();

  await homeCard.getByRole("button", { name: "Workout options" }).click();
  await page.getByRole("button", { name: "Delete workout" }).click();
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Home delete")).toHaveCount(0);
  await expect(page.getByText("Detail delete")).toBeVisible();

  // From the workout detail screen.
  await page.goto("/history/h2");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Delete workout" }).click();
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card).toHaveCount(0);
  await expect(page).toHaveURL(/\/history\/h2$/);

  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Delete workout" }).click();
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Detail delete")).toHaveCount(0);

  // Gone after a reload too.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Home delete")).toHaveCount(0);
  await expect(page.getByText("Detail delete")).toHaveCount(0);
});
