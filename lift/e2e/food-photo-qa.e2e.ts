import { test, expect, type Page } from "@playwright/test";

// QA: leaving while the answer is on its way, and a second tap. The AI route is stubbed.

const ROUTE = "**/api/ai/log-food";
const PHOTO = {
  name: "meal.png",
  mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
};

async function openFood(page: Page) {
  await page.goto("/food");
  await page.waitForLoadState("networkidle");
  await page.getByRole("dialog", { name: "Set up Food" }).getByRole("button", { name: "Back" }).click();
  await expect(page.getByText("Log your first meal")).toBeVisible();
}

async function dalId(page: Page) {
  const { foods } = (await (await page.request.get("/foods.json")).json()) as { foods: { id: string; name: string }[] };
  return foods.find((f) => f.name === "Dal")!.id;
}

test("leaving the photo screen early opens nothing later, and a double tap logs once", async ({ page }) => {
  await openFood(page);
  const dal = await dalId(page);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let calls = 0;
  await page.route(ROUTE, async (route) => {
    if (++calls === 1) await held;
    // The first request is aborted by the app, so answering it may fail.
    await route.fulfill({ json: { items: [{ name: "dal", food_id: dal, item: null, grams: 200, rough: true }] } }).catch(() => {});
  });

  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByLabel("Photo").setInputFiles(PHOTO);
  await expect.poll(() => calls).toBe(1);
  await page.getByRole("button", { name: "Back" }).click();
  release();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByLabel("Photo").setInputFiles(PHOTO);
  await page.getByRole("dialog", { name: "Check and log" }).getByRole("button", { name: "Log it" }).dblclick();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: /^Dal/ })).toHaveCount(1);
});
