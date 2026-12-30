import { test, expect, type Page } from "@playwright/test";

// The calorie goal learned from the log: four weeks of food and weigh-ins are put in the
// device database, then the suggestion is used on Food and checked on Edit goal.

async function seed(page: Page, days: number, weighIns: number) {
  await page.goto("/food");
  await page.waitForLoadState("networkidle");
  await page.getByRole("textbox", { name: "Weight" }).fill("80");
  await page.getByRole("textbox", { name: "Height" }).fill("180");
  await page.getByRole("combobox", { name: "Sex" }).selectOption("male");
  await page.getByLabel("Birth date").fill("1996-01-01");
  await page.getByRole("textbox", { name: "Calories a day" }).fill("2700");
  await page.getByRole("button", { name: "Start logging" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(
    async ([d, w]) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction(["meals", "measurements"], "readwrite");
      const key = (back: number) => {
        const t = new Date();
        t.setDate(t.getDate() - back);
        return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
      };
      const measured = tx.objectStore("measurements").getAll();
      await new Promise((resolve) => (measured.onsuccess = resolve));
      for (const m of measured.result) if (m.type === "body_weight") tx.objectStore("measurements").delete(m.id);
      for (let i = 1; i <= d; i++) {
        const at = `${key(i)}T02:00:00.000Z`;
        tx.objectStore("meals").put({
          id: crypto.randomUUID(), date: key(i), eaten_at: at, name: "All food", serves: 1, source: "manual", photo_path: null, updated_at: at, deleted_at: null,
          ingredients: [{ food_id: "own", name: "All food", grams: 1000, unit: "g", amount: 1000, rough: false, per100: { kcal: 240, protein: 12 } }],
        });
      }
      // Losing 0.25 kg a week.
      for (let i = 0; i < w; i++) tx.objectStore("measurements").put({ id: crypto.randomUUID(), type: "body_weight", value: 80 + (0.25 / 7) * i * 3, date: key(i * 3) });
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
    },
    [days, weighIns] as const,
  );
  await page.reload();
  await page.waitForLoadState("networkidle");
}
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("a learned goal is suggested, used in one tap and kept after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await seed(page, 24, 9);
  const card = page.getByRole("region", { name: "Calorie goal suggestion" });
  await expect(card).toContainText("2,675 a day");
  await expect(card).toContainText("down 0.25 kg a week");
  expect(await fits(page)).toBe(true);
  await card.getByRole("button", { name: /^Use / }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Calories eaten").or(page.getByText("Calories left"))).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Edit goal" }).click();
  await expect(page.getByRole("region", { name: "What you burn" })).toContainText("You burn about 2,675 a day");
  await expect(page.getByRole("textbox", { name: "Calories a day" })).not.toHaveValue("2700");
  expect(await fits(page)).toBe(true);
});

test("with too little logged, Edit goal shows how far along it is and Food suggests nothing", async ({ page }) => {
  await seed(page, 9, 3);
  await expect(page.getByRole("region", { name: "Calorie goal suggestion" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit goal" }).click();
  const burn = page.getByRole("region", { name: "What you burn" });
  await expect(burn).toContainText("9 of 14");
  await expect(burn).toContainText("3 of 6");
});
