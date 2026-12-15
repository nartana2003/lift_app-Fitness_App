import { test, expect, type Page } from "@playwright/test";

// The user's own photo or video link for an exercise (built-in or custom):
// added from the exercise page, shown wherever the exercise picture shows,
// kept across a reload, queued for upload, and removed again. TikTok and
// YouTube links fill the picture from the post's cover; Instagram gives none.
// The details route is stubbed (the e2e build has no Supabase, so the upload
// itself is covered by the unit and integration tests).
const PIXEL_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PIXEL = `data:image/png;base64,${PIXEL_B64}`;
const TIKTOK = "https://www.tiktok.com/@scout2015/video/6718335390845095173";
const YOUTUBE = "https://www.youtube.com/shorts/dQw4w9WgXcQ";
const YT_COVER = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
const INSTAGRAM = "https://www.instagram.com/reel/Cabc123xyz/";
// A built-in exercise with no picture, and one with pictures.
const HALO = { id: "Kettlebell_Halo", name: "Kettlebell Halo" };
const SQUAT = { id: "Barbell_Squat", name: "Barbell Squat" };

type Row = { exercise_id: string; photo: string | null; thumbnail_url: string | null; video_url: string | null };

/** The pictures table and the queued uploads, read without Dexie. */
async function snapshot(page: Page): Promise<{ media: Row[]; outbox: { table: string; row: Row }[] }> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const all = <T,>(name: string) =>
      new Promise<T[]>((resolve, reject) => {
        const q = db.transaction([name]).objectStore(name).getAll();
        q.onsuccess = () => resolve(q.result as T[]);
        q.onerror = () => reject(q.error);
      });
    const out = { media: await all<Row>("exercise_media"), outbox: await all<{ table: string; row: Row }>("outbox") };
    db.close();
    return out;
  });
}

async function openExercise(page: Page, id: string) {
  await page.goto(`/exercises/${id}`);
  await page.waitForLoadState("networkidle");
}

/** Stub the link details route (the cover lookup) with `answer`. */
const stubDetails = (page: Page, answer: object) => page.route("**/api/social/import", (route) => route.fulfill({ json: answer }));

const sheet = (page: Page) => page.getByRole("dialog", { name: "Add photo or video" });

test("a photo on a built-in exercise shows on its page and in the grid, survives a reload, and can be removed", async ({ page }) => {
  await openExercise(page, HALO.id);
  await expect(page.getByRole("img", { name: `No photo of ${HALO.name}` })).toBeVisible();
  const add = page.getByRole("button", { name: "Add photo or video" });
  // A full 44px tap target.
  expect((await add.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await add.click();

  await expect(sheet(page).getByRole("button", { name: "Take or choose a photo" })).toBeVisible();
  await expect(sheet(page).getByText("Instagram links give no picture, so add a photo as well.")).toBeVisible();
  await expect(sheet(page).getByRole("button", { name: "Save" })).toBeDisabled();
  await sheet(page).getByLabel("Photo file").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: Buffer.from(PIXEL_B64, "base64") });
  await expect(sheet(page).getByRole("img", { name: "Your photo" })).toBeVisible();
  await sheet(page).getByRole("button", { name: "Save" }).click();
  await expect(sheet(page)).toHaveCount(0);

  // Shrunk on the device to a small JPEG data URL.
  const hero = page.getByRole("img", { name: HALO.name, exact: true });
  await expect(hero).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await expect(page.getByRole("button", { name: "Change photo or video" })).toBeVisible();
  const s = await snapshot(page);
  expect(s.media).toHaveLength(1);
  expect(s.media[0].photo!.length).toBeLessThanOrEqual(300_000);
  expect(s.outbox.map((o) => [o.table, o.row.exercise_id])).toEqual([["exercise_media", HALO.id]]);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(hero).toHaveAttribute("src", /^data:image\/jpeg;base64,/);

  // The grid uses it too.
  await page.goto("/exercises");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("Search for exercises").fill(HALO.name);
  await expect(page.locator(`img[alt="${HALO.name} demonstration"]`).first()).toHaveAttribute("src", /^data:image\/jpeg;base64,/);

  // Remove: back to the muscle figure, and the removal is queued for the other devices.
  await openExercise(page, HALO.id);
  await page.getByRole("button", { name: "Change photo or video" }).click();
  await sheet(page).getByRole("button", { name: "Remove photo and video" }).click();
  await expect(page.getByRole("img", { name: `No photo of ${HALO.name}` })).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: "Add photo or video" })).toBeVisible();
  const after = await snapshot(page);
  expect(after.media).toEqual([expect.objectContaining({ exercise_id: HALO.id, photo: null, thumbnail_url: null, video_url: null })]);
  expect(after.outbox).toHaveLength(2);
});

test("tiktok: the link's cover replaces the built-in pictures and drives the watch button", async ({ page }) => {
  await stubDetails(page, { platform: "tiktok", title: null, thumbnail_url: null, creator: null, cover_data_url: PIXEL });
  await openExercise(page, SQUAT.id);
  await expect(page.getByRole("link", { name: "Watch on TikTok" })).toBeVisible();
  await page.getByRole("button", { name: "Change photo or video" }).click();
  await sheet(page).getByRole("textbox", { name: "Video link" }).fill(TIKTOK);
  await sheet(page).getByRole("button", { name: "Save" }).click();
  await expect(sheet(page)).toHaveCount(0);

  await expect(page.getByRole("img", { name: SQUAT.name, exact: true })).toHaveAttribute("src", PIXEL);
  await expect(page.getByRole("link", { name: "Watch original TikTok video" })).toHaveAttribute("href", TIKTOK);
  await expect(page.getByRole("link", { name: "Watch on TikTok" })).toHaveCount(0);

  // Removing brings the catalogue pictures and the TikTok search back.
  await page.getByRole("button", { name: "Change photo or video" }).click();
  await sheet(page).getByRole("button", { name: "Remove photo and video" }).click();
  await expect(page.getByRole("link", { name: "Watch on TikTok" })).toBeVisible();
  await expect(page.locator(`img[src="${PIXEL}"]`)).toHaveCount(0);
});

test("youtube: the link's cover becomes the picture", async ({ page }) => {
  await stubDetails(page, { platform: "youtube", title: "Shorts", thumbnail_url: YT_COVER, creator: null });
  await page.route(YT_COVER, (route) => route.fulfill({ contentType: "image/png", body: Buffer.from(PIXEL_B64, "base64") }));
  await openExercise(page, HALO.id);
  await page.getByRole("button", { name: "Add photo or video" }).click();
  await sheet(page).getByRole("textbox", { name: "Video link" }).fill(YOUTUBE);
  await sheet(page).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("img", { name: HALO.name, exact: true })).toHaveAttribute("src", YT_COVER);
  await expect(page.getByRole("link", { name: "Watch original YouTube video" })).toHaveAttribute("href", YOUTUBE);
});

test("instagram: no picture from the link, so a photo is added with it and wins", async ({ page }) => {
  await stubDetails(page, { platform: "instagram", manual: true });
  await openExercise(page, HALO.id);
  await page.getByRole("button", { name: "Add photo or video" }).click();
  await sheet(page).getByRole("textbox", { name: "Video link" }).fill(INSTAGRAM);
  await sheet(page).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("link", { name: "Watch original Instagram video" })).toHaveAttribute("href", INSTAGRAM);
  await expect(page.getByRole("img", { name: `No photo of ${HALO.name}` })).toBeVisible();

  await page.getByRole("button", { name: "Add photo or video" }).click();
  await expect(sheet(page).getByRole("textbox", { name: "Video link" })).toHaveValue(INSTAGRAM);
  await sheet(page).getByLabel("Photo file").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: Buffer.from(PIXEL_B64, "base64") });
  await expect(sheet(page).getByRole("img", { name: "Your photo" })).toBeVisible();
  await sheet(page).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("img", { name: HALO.name, exact: true })).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await expect(page.getByRole("link", { name: "Watch original Instagram video" })).toBeVisible();
});

test("a custom exercise gets the same button, and unsafe links are refused", async ({ page }) => {
  await page.goto("/exercises/new");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("e.g. Lever Hip Abduction").fill("E2E Media fly");
  // "fly" auto-fills Chest.
  await page.getByPlaceholder("e.g. Lever Hip Abduction").press("Enter");
  await expect(page.getByText("Filled in from the name. Tap anything to change it.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Primary muscles/ })).toContainText("Chest");
  await page.getByRole("button", { name: "Create exercise" }).click();
  await expect(page).toHaveURL(/\/exercises\/custom-/);
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: "Add photo or video" }).click();
  await sheet(page).getByRole("textbox", { name: "Video link" }).fill("javascript:alert(1)");
  await expect(sheet(page).getByText("Paste the full link, starting with https://")).toBeVisible();
  await expect(sheet(page).getByRole("button", { name: "Save" })).toBeDisabled();
  await sheet(page).getByRole("button", { name: "Cancel" }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect((await snapshot(page)).media).toEqual([]);
});
