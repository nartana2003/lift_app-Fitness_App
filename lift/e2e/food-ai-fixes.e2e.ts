import { test, expect } from "@playwright/test";

// Profile, Food AI, Fixes: a meal logged by words and changed before logging shows up.
// The server has no AI key here, so the AI route is stubbed.

test("a fixed AI meal shows under Profile, Food AI", async ({ page }) => {
  await page.goto("/food");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Back" }).click();
  const { foods } = (await (await page.request.get("/foods.json")).json()) as { foods: { id: string; name: string }[] };
  const dal = foods.find((f) => f.name === "Dal")!.id;
  await page.route("**/api/ai/log-food", (route) => route.fulfill({ json: { items: [{ name: "dal", food_id: dal, item: null, grams: 200, rough: true }] } }));

  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("button", { name: "Say it" }).click();
  await page.getByRole("textbox", { name: "What did you eat?" }).fill("dal");
  await page.getByRole("button", { name: "Send" }).click();
  const check = page.getByRole("dialog", { name: "Check and log" });
  await check.getByRole("button", { name: /^Dal/ }).click();
  await page.getByLabel("Amount", { exact: true }).fill("300");
  await page.getByRole("button", { name: "Done" }).click();
  await check.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto("/profile");
  await page.getByRole("button", { name: /Food AI/ }).click();
  await page.getByRole("link", { name: /Fixes/ }).click();
  await expect(page.getByText("of 1 AI meal fixed this month")).toBeVisible();
  await expect(page.getByText("AI guessed about 100 g too low")).toBeVisible();
});
