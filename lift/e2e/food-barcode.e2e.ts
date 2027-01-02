import { test, expect, type Page } from "@playwright/test";

// Log a packaged food by barcode. Open Food Facts is stubbed at our own route, and the
// test browser has no camera, so the number is typed (the camera and photo reading are
// covered by the component tests and need a real phone).

const CODE = "4006381333931";
const product = {
  id: `off:${CODE}`,
  name: "Muesli bar, oats and nuts",
  brand: "Sample Co",
  per100: { kcal: 451, protein: 11.4, carbs: 54.3, fat: 20 },
  serving: 35,
  listsVitamins: false,
};

async function openBarcode(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("navigation").getByRole("link", { name: "Food" }).click();
  await expect(page.getByRole("dialog", { name: "Set up Food" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("dialog", { name: "Log food" }).getByRole("button", { name: "Barcode" }).click();
  await expect(page.getByRole("dialog", { name: "Barcode" })).toBeVisible();
}

test("scan by typing the number, log one serving, and it stays after a reload", async ({ page }) => {
  let lookups = 0;
  await page.route("**/api/food/barcode?*", (route) => {
    lookups++;
    return route.fulfill({ json: { product } });
  });
  await openBarcode(page);
  await expect(page.getByText("The camera is not available. Type the number or use a photo.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole("textbox", { name: "Barcode number" }).fill("123");
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText("That is not a barcode number.")).toBeVisible();
  expect(lookups).toBe(0);

  await page.getByRole("textbox", { name: "Barcode number" }).fill(CODE);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByRole("heading", { name: product.name })).toBeVisible();
  await expect(page.getByText("158 kcal")).toBeVisible();
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const logged = page.getByRole("button", { name: new RegExp(product.name) });
  await expect(logged).toHaveCount(1);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(logged).toHaveCount(1);

  // The same barcode again comes from the copy on the phone.
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("dialog", { name: "Log food" }).getByRole("button", { name: "Barcode" }).click();
  await page.getByRole("textbox", { name: "Barcode number" }).fill(CODE);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByRole("heading", { name: product.name })).toBeVisible();
  expect(lookups).toBe(1);
});

test("with no serving size listed, a rescan starts at the amount logged last time, after a reload too", async ({ page }) => {
  await page.route("**/api/food/barcode?*", (route) => route.fulfill({ json: { product: { ...product, serving: null } } }));
  await openBarcode(page);
  await page.getByRole("textbox", { name: "Barcode number" }).fill(CODE);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText("no serving size listed, check the pack")).toBeVisible();
  const amount = page.getByRole("textbox", { name: "Amount in grams" });
  await expect(amount).toHaveValue("100");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await amount.fill("7.6");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: new RegExp(product.name) })).toHaveCount(1);
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("dialog", { name: "Log food" }).getByRole("button", { name: "Barcode" }).click();
  await page.getByRole("textbox", { name: "Barcode number" }).fill(CODE);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(amount).toHaveValue("7.6");
});

test("a kept copy with a serving of 100 g is looked up again and starts at the corrected serving", async ({ page }) => {
  let serving = 100;
  await page.route("**/api/food/barcode?*", (route) => route.fulfill({ json: { product: { ...product, serving } } }));
  await openBarcode(page);
  const lookUp = async () => {
    await page.getByRole("textbox", { name: "Barcode number" }).fill(CODE);
    await page.getByRole("button", { name: "Look up" }).click();
  };
  await lookUp();
  await expect(page.getByText("1 serving is 100 g")).toBeVisible();
  serving = 7.6;
  await page.getByRole("button", { name: "Back" }).click();
  await lookUp();
  await expect(page.getByText("1 serving is 7.6 g")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Amount in grams" })).toHaveValue("7.6");
});

test("a product that is not found says so and keeps the number box", async ({ page }) => {
  await page.route("**/api/food/barcode?*", (route) => route.fulfill({ status: 404, json: { error: "not_found" } }));
  await openBarcode(page);
  await page.getByRole("textbox", { name: "Barcode number" }).fill(CODE);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText(/No product with that barcode/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Barcode number" })).toBeVisible();
});

test("a product with impossible numbers shows a warning before it is logged", async ({ page }) => {
  await page.route("**/api/food/barcode?*", (route) => route.fulfill({ json: { product: { ...product, per100: { kcal: 2500, protein: 300, carbs: 0, fat: 0 } } } }));
  await openBarcode(page);
  await page.getByRole("textbox", { name: "Barcode number" }).fill(CODE);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByText("These numbers look wrong")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Log it" })).toBeEnabled();
});
