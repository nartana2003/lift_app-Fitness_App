import { test, expect, type Page } from "@playwright/test";

// While a rest runs, the same rest card as the workout screen docks above the tab bar on every tab,
// and Home's "Workout in progress" pill sits above it.

async function startWorkoutAndRest(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Start Workout" }).click();
  await expect(page).toHaveURL(/\/workout$/);
  await page.evaluate(() =>
    localStorage.setItem("lift:rest", JSON.stringify({ endsAt: Date.now() + 90_000, total: 90, label: "Rest" })),
  );
  // The rest store reads localStorage on load.
  await page.goto("/");
  await page.waitForLoadState("networkidle");
}

test("rest card docks above the tab bar on Home and other tabs, pill clears it, Skip hides it", async ({ page }) => {
  await startWorkoutAndRest(page);

  const check = async () => {
    await expect(page.getByRole("button", { name: "Skip" })).toBeVisible();
    await expect(page.getByRole("button", { name: "+15s" })).toBeVisible();
    const nav = (await page.getByRole("navigation").boundingBox())!;
    const c = (await page.getByRole("button", { name: "Skip" }).locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]").boundingBox())!;
    expect(c.y + c.height).toBeLessThanOrEqual(nav.y + 1);
    expect(nav.y - (c.y + c.height)).toBeLessThan(40);
    return c;
  };

  const c = await check();
  const pill = (await page.getByRole("link", { name: "Workout in progress" }).boundingBox())!;
  expect(pill.y + pill.height).toBeLessThanOrEqual(c.y);
  expect(c.y - (pill.y + pill.height)).toBeLessThan(40);

  await page.getByRole("link", { name: "Exercises" }).click();
  await expect(page).toHaveURL(/\/exercises/);
  await check();

  await page.getByRole("link", { name: "Home" }).click();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
  // Without a timer the pill is back just above the tab bar.
  const nav = (await page.getByRole("navigation").boundingBox())!;
  const back = (await page.getByRole("link", { name: "Workout in progress" }).boundingBox())!;
  expect(nav.y - (back.y + back.height)).toBeLessThan(40);
});
