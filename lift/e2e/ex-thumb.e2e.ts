import { test, expect, type Page } from "@playwright/test";

// Exercises created from a TikTok or Instagram link: the original-video button
// names the platform, the video's thumbnail is the exercise picture, and a
// custom exercise can be deleted. Without a picture, the muscle figure stands
// in on the exercise page and in the grid. The details route is stubbed for the UI
// flows; the last two tests call the real route.
const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const TIKTOK = "https://www.tiktok.com/@scout2015/video/6718335390845095173";
const INSTAGRAM = "https://www.instagram.com/reel/Cabc123xyz/";

async function createFromLink(page: Page, name: string, link: string, answer: object) {
  await page.route("**/api/social/import", (route) => route.fulfill({ json: answer }));
  await page.goto("/exercises/new");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("e.g. Lever Hip Abduction").fill(name);
  // Enter runs the auto-fill; wait for its note so the chip tap below is not undone by it.
  await page.getByPlaceholder("e.g. Lever Hip Abduction").press("Enter");
  await expect(page.getByText(/^(Filled in from the name|Could not tell from the name)/)).toBeVisible();
  await page.getByRole("button", { name: /^Primary muscles/ }).click();
  await page.getByRole("button", { name: "Chest", exact: true }).click();
  await page.getByPlaceholder("TikTok, Instagram or YouTube link").fill(link);
  await page.getByRole("button", { name: "Create exercise" }).click();
  await expect(page).toHaveURL(/\/exercises\/custom-/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

async function deleteIt(page: Page) {
  await page.getByRole("button", { name: "Exercise options" }).click();
  await page.getByRole("button", { name: "Delete exercise" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(/\/exercises$/);
}

test("tiktok: platform button, thumbnail picture, delete", async ({ page }) => {
  await createFromLink(page, "E2E Tiktok press", TIKTOK, { platform: "tiktok", title: null, thumbnail_url: null, creator: null, cover_data_url: PIXEL });
  const watch = page.getByRole("link", { name: "Watch original TikTok video" });
  await expect(watch).toHaveAttribute("href", TIKTOK);
  await expect(page.getByRole("link", { name: "Watch on TikTok" })).toHaveCount(0);
  await expect(page.locator(`img[alt="E2E Tiktok press"]`)).toHaveAttribute("src", PIXEL);
  await deleteIt(page);
  await expect(page.getByText("E2E Tiktok press")).toHaveCount(0);
});

test("instagram: platform button, thumbnail picture, delete", async ({ page }) => {
  await createFromLink(page, "E2E Insta curl", INSTAGRAM, { platform: "instagram", title: null, thumbnail_url: "https://scontent.cdninstagram.com/t.jpg", creator: null });
  const watch = page.getByRole("link", { name: "Watch original Instagram video" });
  await expect(watch).toHaveAttribute("href", INSTAGRAM);
  await expect(page.getByRole("link", { name: "Watch on TikTok" })).toHaveCount(0);
  await expect(page.locator(`img[alt="E2E Insta curl"]`)).toHaveAttribute("src", "https://scontent.cdninstagram.com/t.jpg");
  await deleteIt(page);
});

test("instagram without a thumbnail still saves, shows the button and the muscle figure", async ({ page }) => {
  await createFromLink(page, "E2E Insta plain", INSTAGRAM, { platform: "instagram", manual: true });
  await expect(page.getByRole("link", { name: "Watch original Instagram video" })).toBeVisible();
  await expect(page.locator(`img[alt="E2E Insta plain"]`)).toHaveCount(0);

  // On the exercise page the 4:3 box holds the figure, centred, with the camera button at its bottom right.
  const tile = page.getByRole("img", { name: "No photo of E2E Insta plain" });
  await expect(tile.locator("svg")).toBeVisible();
  const box = tile.locator("..");
  const hero = (await box.boundingBox())!;
  expect(hero.width / hero.height).toBeCloseTo(4 / 3, 1);
  const body = (await tile.locator("svg").boundingBox())!;
  expect(body.height / hero.height).toBeGreaterThan(0.55);
  expect(body.height / hero.height).toBeLessThanOrEqual(0.7);
  expect(body.y + body.height / 2).toBeCloseTo(hero.y + hero.height / 2, 0);
  await expect(box.getByRole("button")).toHaveCount(1);
  const add = (await box.getByRole("button", { name: "Add photo or video" }).boundingBox())!;
  expect(add.x + add.width).toBeCloseTo(hero.x + hero.width - 8, 0);
  expect(add.y + add.height).toBeCloseTo(hero.y + hero.height - 8, 0);

  // The figure fills about 90% of the square picture area of its card in the grid.
  const fills = async (name: string) => {
    const tile = page.getByRole("img", { name: `No photo of ${name}` });
    await expect(tile.locator("svg")).toBeVisible();
    const outer = (await tile.boundingBox())!;
    const figure = (await tile.locator("svg").boundingBox())!;
    expect(figure.height / outer.height).toBeGreaterThan(0.8);
    expect(figure.height / outer.height).toBeLessThanOrEqual(0.92);
    return outer;
  };
  await page.goto("/exercises");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("Search for exercises").fill("E2E Insta plain");
  const square = await fills("E2E Insta plain");
  expect(square.width / square.height).toBeCloseTo(1, 1);
});

test("a built-in exercise has no delete button", async ({ page }) => {
  await page.goto("/exercises/Crunches");
  await expect(page.getByRole("heading", { name: "Crunches" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Exercise options" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete exercise" })).toHaveCount(0);
});

test("real route: tiktok link gives a stored cover image", async ({ request }) => {
  const res = await request.post("/api/social/import", { data: { url: TIKTOK }, timeout: 25_000 });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.platform).toBe("tiktok");
  expect(body.cover_data_url ?? body.thumbnail_url).toMatch(/^(data:image\/(jpeg|png|webp);base64,|https:\/\/)/);
});

test("real route: instagram link answers manual", async ({ request }) => {
  const res = await request.post("/api/social/import", { data: { url: INSTAGRAM } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ platform: "instagram", manual: true });
});
