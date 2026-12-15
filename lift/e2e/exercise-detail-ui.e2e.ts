import { test, expect, type Page } from "@playwright/test";

// Exercise detail UI: a pill Rename button, accessible rename and delete sheets
// (Cancel, Escape, focus back on the opener), the options menu of a custom
// exercise, 44px header tap targets, the
// session log in a Collapsible, and Add to workout. Runs on phone and desktop widths.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const SIZES = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 900 },
];

async function seedSession(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(async (bench) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const at = "2026-11-10T09:00:00.000Z";
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    tx.objectStore("workouts").put({ id: "e2e-w", started_at: at, ended_at: at, notes: null, routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-we", workout_id: "e2e-w", exercise_id: bench, position: 0 });
    [8, 9].forEach((reps, i) =>
      tx.objectStore("sets").put({ id: `e2e-s${i}`, workout_exercise_id: "e2e-we", set_no: i + 1, reps, weight: 23, is_warmup: false, rir: null, completed_at: at }),
    );
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, BENCH);
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("rename via the pill: Escape, Cancel, save and reset", async ({ page }) => {
      await page.goto(`/exercises/${BENCH}`);
      await page.waitForLoadState("networkidle");
      const original = await page.getByRole("heading", { level: 1 }).innerText();

      // Header tap targets are at least 44px and the page does not scroll sideways.
      const rename = page.getByRole("button", { name: "Rename" });
      for (const el of [rename, page.getByRole("link", { name: "Back" })]) {
        const box = (await el.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.width).toBeGreaterThanOrEqual(44);
      }
      expect(await rename.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      // Escape closes and gives focus back to Rename.
      await rename.click();
      const sheet = page.getByRole("dialog", { name: "Rename exercise" });
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveAttribute("aria-modal", "true");
      const input = page.getByRole("textbox", { name: "Exercise name" });
      await expect(input).toBeFocused();
      // Tab and Shift+Tab stay inside the sheet: input, Save name, Cancel.
      await page.keyboard.press("Shift+Tab");
      await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(input).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(sheet.getByRole("button", { name: "Save name" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(input).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await expect(rename).toBeFocused();

      // Cancel closes without renaming.
      await rename.click();
      await input.fill("Not this");
      await sheet.getByRole("button", { name: "Cancel" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1, name: original })).toBeVisible();

      // Save, then reset to the original name.
      await rename.click();
      await input.fill("My Bench");
      await sheet.getByRole("button", { name: "Save name" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "My Bench" })).toBeVisible();
      await expect(page.getByText(`Originally “${original}”`)).toHaveCount(0);
      await page.reload();
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1, name: "My Bench" })).toBeVisible();
      await rename.click();
      await expect(sheet.getByText(`Original: ${original}`)).toBeVisible();
      await sheet.getByRole("button", { name: "Reset to original" }).click();
      await expect(page.getByRole("heading", { level: 1, name: original })).toBeVisible();
    });

    test("session log expands, and Add to workout starts a workout", async ({ page }) => {
      await seedSession(page);
      await page.goto(`/exercises/${BENCH}`);
      await page.waitForLoadState("networkidle");

      const history = page.getByRole("button", { name: /History/ });
      await expect(history).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByText("1 session", { exact: true })).toBeVisible();
      await expect(page.getByText("8×23, 9×23")).toHaveCount(0);
      await history.click();
      await expect(history).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByText("8×23, 9×23")).toBeVisible();

      await page.getByRole("button", { name: "Add to workout" }).click();
      await expect(page).toHaveURL(/\/workout/);
      await page.goto(`/exercises/${BENCH}`);
      await expect(page.getByRole("button", { name: "In your workout" })).toBeDisabled();
    });

    test("delete a custom exercise through the menu: Cancel and Escape keep it, Delete removes it", async ({ page }) => {
      const name = `E2E Detail ${size.name}`;
      await page.goto("/exercises/new");
      await page.waitForLoadState("networkidle");
      await page.getByPlaceholder("e.g. Lever Hip Abduction").fill(name);
      await page.getByPlaceholder("e.g. Lever Hip Abduction").press("Enter");
      await expect(page.getByText("Could not tell from the name. Pick below.")).toBeVisible();
      await page.getByRole("button", { name: /^Primary muscles/ }).click();
      await page.getByRole("button", { name: "Chest", exact: true }).click();
      await page.getByRole("button", { name: "Create exercise" }).click();
      await expect(page).toHaveURL(/\/exercises\/custom-/);
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

      const more = page.getByRole("button", { name: "Exercise options" });
      const menu = page.getByRole("dialog", { name: "Exercise options" });
      const openDelete = async () => {
        await more.click();
        await menu.getByRole("button", { name: "Delete exercise" }).click();
      };
      const sheet = page.getByRole("dialog", { name: `Delete ${name}?` });
      // A 44px options button stands in for Rename, and nothing deletes from the page itself.
      const box = (await more.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      await expect(page.getByRole("button", { name: "Rename" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Delete exercise" })).toHaveCount(0);

      // Without a picture, the camera button sits in the figure box and TikTok is full width below.
      const tiktok = (await page.getByRole("link", { name: "Watch on TikTok" }).boundingBox())!;
      const figure = page.getByRole("img", { name: `No photo of ${name}` }).locator("..");
      const hero = (await figure.boundingBox())!;
      const add = (await figure.getByRole("button", { name: "Add photo or video" }).boundingBox())!;
      expect(add.y + add.height).toBeLessThanOrEqual(hero.y + hero.height);
      expect(Math.abs(tiktok.width - hero.width)).toBeLessThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      // Rename from the menu opens the usual sheet, and closing it returns to the options button.
      await more.click();
      await menu.getByRole("button", { name: "Rename" }).click();
      await expect(page.getByRole("textbox", { name: "Exercise name" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(more).toBeFocused();

      // The sheet opens on Cancel, so Enter does not delete.
      await openDelete();
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(sheet).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

      await openDelete();
      await sheet.getByRole("button", { name: "Cancel" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(more).toBeFocused();

      await openDelete();
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

      await openDelete();
      await sheet.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(page).toHaveURL(/\/exercises$/);
      await page.reload();
      await page.waitForLoadState("networkidle");
      await expect(page.getByText(name)).toHaveCount(0);
    });

    test("an unknown exercise says it was not found and has a way back", async ({ page }) => {
      await page.goto("/exercises/no-such-exercise");
      await page.waitForLoadState("networkidle");
      await expect(page.getByText(/Exercise not found/)).toBeVisible();
      await page.getByRole("link", { name: "Back" }).click();
      await expect(page).toHaveURL(/\/exercises$/);
    });
  });
}
