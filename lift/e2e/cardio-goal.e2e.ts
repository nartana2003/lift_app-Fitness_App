import { test, expect, type Page } from "@playwright/test";

// Cardio goal card on Progress, directly above Weekly goals: weekly cardio minutes
// (running and rope jumping count double) against an editable goal, plus the km total.

const cardioCard = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Cardio goal" }) });
const goalsCard = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Weekly goals" }) });
const line = (page: Page, text: string) => cardioCard(page).locator("span").filter({ hasText: new RegExp(`^${text}$`) });

/** A finished workout started two minutes ago: 30 min treadmill run (6 km), 30 min bike (8.2 km), 5 min rope. */
async function seedCardio(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const start = new Date(Date.now() - 120e3);
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    tx.objectStore("workouts").put({ id: "e2e-cardio-w", started_at: start.toISOString(), ended_at: new Date().toISOString(), notes: null, routine_id: null });
    const ex: [string, number, number | null][] = [
      ["Running_Treadmill", 1800, 6],
      ["Bicycling", 1800, 8.2],
      ["Rope_Jumping", 300, null],
    ];
    ex.forEach(([id, sec, km], p) => {
      tx.objectStore("workout_exercises").put({ id: `e2e-cardio-we${p}`, workout_id: "e2e-cardio-w", exercise_id: id, position: p });
      tx.objectStore("sets").put({
        id: `e2e-cardio-s${p}`,
        workout_exercise_id: `e2e-cardio-we${p}`,
        set_no: 1,
        reps: 0,
        weight: 0,
        is_warmup: false,
        rir: null,
        completed_at: start.toISOString(),
        duration_sec: sec,
        distance_km: km,
      });
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

test("a fresh profile shows the cardio goal at 0 of 150, above Weekly goals", async ({ page }) => {
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const c = cardioCard(page);
  await expect(c).toBeVisible();
  await expect(line(page, "0 / 150 min")).toBeVisible();
  await expect(line(page, "0 km")).toBeVisible();
  await expect(c.getByRole("progressbar", { name: "Cardio minutes this week" })).toHaveAttribute("aria-valuenow", "0");
  // Directly above the Weekly goals card.
  const cardioBox = (await c.boundingBox())!;
  const goalsBox = (await goalsCard(page).boundingBox())!;
  expect(cardioBox.y + cardioBox.height).toBeLessThanOrEqual(goalsBox.y);
  expect(await c.evaluate((el) => el.nextElementSibling?.querySelector("h2")?.textContent)).toBe("Weekly goals");
});

test("counts logged cardio with running and rope doubled, and km plain", async ({ page }) => {
  await seedCardio(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  // Run 30 x 2 + bike 30 + rope 5 x 2 = 100 minutes; 6 + 8.2 = 14.2 km.
  await expect(line(page, "100 / 150 min")).toBeVisible();
  await expect(line(page, "14.2 km")).toBeVisible();
});

test("the info note cites the WHO guidelines", async ({ page }) => {
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const c = cardioCard(page);
  await c.getByRole("button", { name: "About Cardio goal" }).click();
  const note = c.getByRole("note");
  await expect(note).toContainText("Aim for 150+ minutes of moderate cardio a week. Running and rope jumping count double.");
  const link = note.getByRole("link", { name: "World Health Organization guidelines, 2020" });
  await expect(link).toHaveText("World Health Organization guidelines, 2020");
  await expect(link).toHaveAttribute("href", "https://doi.org/10.1136/bjsports-2020-102955");
  await page.keyboard.press("Escape");
  await expect(note).toHaveCount(0);
});

test("editing the goal saves it and it stays after a reload; Cancel keeps the old one", async ({ page }) => {
  await seedCardio(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const c = cardioCard(page);

  await c.getByRole("button", { name: "Edit cardio goal" }).click();
  const field = c.getByRole("spinbutton", { name: "Weekly cardio minutes" });
  await expect(field).toHaveValue("150");
  await field.fill("0");
  await expect(c.getByRole("button", { name: "Save" })).toBeDisabled();
  await field.fill("200");
  await c.getByRole("button", { name: "Save" }).click();
  await expect(line(page, "100 / 200 min")).toBeVisible();

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(line(page, "100 / 200 min")).toBeVisible();

  await c.getByRole("button", { name: "Edit cardio goal" }).click();
  await c.getByRole("spinbutton", { name: "Weekly cardio minutes" }).fill("90");
  await c.getByRole("button", { name: "Cancel" }).click();
  await expect(line(page, "100 / 200 min")).toBeVisible();
  await expect(c.getByRole("spinbutton")).toHaveCount(0);
});

test("the Weekly goals Edit pill opens the goals on Coach", async ({ page }) => {
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const edit = goalsCard(page).getByRole("link", { name: "Edit weekly goals" });
  await expect(edit).toHaveText("Edit");
  await expect(goalsCard(page).getByText("Edit goals")).toHaveCount(0);
  await edit.click();
  await expect(page).toHaveURL(/\/coach\?open=goals$/);
  await expect(page.getByRole("button", { name: /^Goals/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("button.chip", { hasText: /^Chest$/ }).first()).toBeVisible();
});

test("tapping the progress bar opens the cardio history sheet, Escape closes it", async ({ page }) => {
  await seedCardio(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  await cardioCard(page).getByRole("button", { name: /^Cardio history/ }).click();
  const sheet = page.getByRole("dialog", { name: "Cardio history" });
  await expect(sheet.getByText("Minutes per week · goal 150")).toBeVisible();
  await expect(sheet.getByText("weeks hit")).toBeVisible();
  await expect(sheet.getByText(/avg/i)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});
