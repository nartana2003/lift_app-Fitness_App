import { test, expect, type Page } from "@playwright/test";

// Logging food by photo and by words. The server has no AI key here, so the AI route is
// stubbed, except in the test of what the app says without one.

const ROUTE = "**/api/ai/log-food";
/** A real 1 x 1 image, so the browser can decode and shrink it. */
const PHOTO = {
  name: "meal.png",
  mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
};

async function openFood(page: Page) {
  await page.goto("/food");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("dialog", { name: "Set up Food" })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByText("Log your first meal")).toBeVisible();
}

/** Two foods that are in the real food file. */
async function twoFoods(page: Page) {
  const { foods } = (await (await page.request.get("/foods.json")).json()) as { foods: { id: string; name: string }[] };
  const id = (name: RegExp) => foods.find((f) => name.test(f.name))!.id;
  return { dal: id(/^Dal$/), rice: id(/^Rice, white, boiled/) };
}
const item = (name: string, food_id: string | null, o: object = {}) => ({ name, food_id, item: null, grams: 200, rough: true, ...o });

test("photo: no food, retake, check, fix, log, and the photo is kept", async ({ page }) => {
  await openFood(page);
  const { dal, rice } = await twoFoods(page);
  const answers = [[], [item("dal", dal), item("white rice", rice), item("poi", null)], [item("dal", null, { item: 0, grams: 300, rough: false })]];
  const asked: Record<string, unknown>[] = [];
  await page.route(ROUTE, async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ json: { items: answers.shift() } });
  });

  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("dialog", { name: "Log food" }).getByLabel("Photo").setInputFiles(PHOTO);
  await expect(page.getByRole("heading", { name: "No food found" })).toBeVisible();
  await page.getByLabel("Retake").setInputFiles(PHOTO);

  const check = page.getByRole("dialog", { name: "Check and log" });
  await expect(check.getByRole("img", { name: "Your meal" })).toBeVisible();
  await expect(check.getByText(/not counted: poi/)).toBeVisible();
  await expect(check.getByRole("button", { name: /^Rice, white/ })).toBeVisible();
  expect(asked[0]).toMatchObject({ photo: { media_type: "image/jpeg" } });

  await check.getByRole("button", { name: "Fix it" }).click();
  await page.getByRole("textbox", { name: "What needs fixing?" }).fill("no rice, 300 g of dal");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(check.getByRole("button", { name: /^Rice, white/ })).toHaveCount(0);
  await expect(check.getByRole("button", { name: /^Dal.*300 g/ })).toBeVisible();
  await check.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  // The AI's first guess is kept as it was before the fix.
  const meals = await page.evaluate(
    () =>
      new Promise<{ ingredients: { grams: number }[]; ai_guess?: { ingredients: { grams: number }[]; missing: { name: string }[] } }[]>((resolve, reject) => {
        const open = indexedDB.open("lift");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction("meals").objectStore("meals").getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result);
          };
        };
      }),
  );
  expect(meals).toHaveLength(1);
  expect(meals[0].ingredients.map((i) => i.grams)).toEqual([300]);
  expect(meals[0].ai_guess?.ingredients.map((i) => i.grams)).toEqual([200, 200]);
  expect(meals[0].ai_guess?.missing.map((m) => m.name)).toEqual(["poi"]);
  await expect(page.getByRole("button", { name: /^Dal/ }).locator("img")).toBeVisible();
  await page.getByRole("button", { name: /^Dal/ }).click();
  await expect(page.getByRole("dialog", { name: "Edit ingredient" }).getByRole("img", { name: "Your meal" })).toBeVisible();
});

test("a logged meal: fix one food, then add its photo once", async ({ page }) => {
  await openFood(page);
  const { dal } = await twoFoods(page);
  const answers = [[item("dal", dal)], [item("dal", null, { item: 0, grams: 300, rough: false })]];
  await page.route(ROUTE, (route) => route.fulfill({ json: { items: answers.shift() } }));
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("button", { name: "Say it" }).click();
  await page.getByRole("textbox", { name: "What did you eat?" }).fill("dal");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("dialog", { name: "Check and log" }).getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: /^Dal/ }).click();
  const food = page.getByRole("dialog", { name: "Edit ingredient" });
  await food.getByRole("button", { name: "Fix it" }).click();
  await page.getByRole("textbox", { name: "What needs fixing?" }).fill("it was 300 g");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(food.getByRole("textbox", { name: "Amount per serve" })).toHaveValue("300");
  await food.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: /^Dal/ }).click();
  await expect(food.getByRole("textbox", { name: "Amount per serve" })).toHaveValue("300");
  await food.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menu").getByLabel("Add photo").setInputFiles(PHOTO);
  await expect(food.getByText("Photo added to the meal.")).toBeVisible();

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Dal/ }).click();
  await expect(food.getByRole("img", { name: "Your meal" })).toBeVisible();
  await food.getByRole("button", { name: "More options" }).click();
  await expect(page.getByRole("menuitem", { name: "Copy to day" })).toBeVisible();
  await expect(page.getByRole("menu").getByLabel("Add photo")).toHaveCount(0);
});

test("say it: typed words become a meal", async ({ page }) => {
  await openFood(page);
  const { dal, rice } = await twoFoods(page);
  await page.route(ROUTE, (route) => route.fulfill({ json: { items: [item("dal", dal), item("white rice", rice)] } }));
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("button", { name: "Say it" }).click();
  await page.getByRole("textbox", { name: "What did you eat?" }).fill("dal and rice, one bowl");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("dialog", { name: "Check and log" }).getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Dal and Rice/ })).toHaveCount(1);
});

test("without an AI key or offline it says so, and search still works", async ({ page, context }) => {
  await openFood(page);
  await page.getByRole("button", { name: "Log food" }).click();
  await page.getByRole("button", { name: "Say it" }).click();
  await page.getByRole("textbox", { name: "What did you eat?" }).fill("dal");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/needs AI, which is not available/)).toBeVisible();
  await context.setOffline(true);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/You are offline/)).toBeVisible();
  await page.getByRole("dialog", { name: "What did you eat?" }).getByRole("button", { name: "Food database" }).click();
  await page.getByRole("searchbox", { name: "Search foods" }).fill("tofu");
  await expect(page.getByRole("button", { name: /tofu/i }).first()).toBeVisible();
  await context.setOffline(false);
});
