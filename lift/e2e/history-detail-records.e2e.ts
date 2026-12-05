import { test, expect, type Page } from "@playwright/test";

// History detail: a set's record badges sit on the right of the set row, on the
// same line as the weight and reps, at phone width and on desktop. Edit mode
// still fits the weight and reps inputs beside the badges. All local.

type SeedSet = { reps: number; weight: number };

// Default: set 1 beats 8 kg x 5 on weight and volume; set 2 earns nothing.
async function seed(page: Page, old: SeedSet = { reps: 5, weight: 8 }, sets: SeedSet[] = [{ reps: 5, weight: 10 }, { reps: 5, weight: 6 }]) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift")))
    .toBe(true);
  await page.evaluate(async ({ old, sets }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const start = new Date(Date.now() - 3 * 864e5);
    const before = new Date(Date.now() - 9 * 864e5);
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    // An earlier session of the same exercise, so the later one can beat it.
    tx.objectStore("workouts").put({ id: "e2e-hr-old", started_at: before.toISOString(), ended_at: new Date(before.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-hr-old-we", workout_id: "e2e-hr-old", exercise_id: "3_4_Sit-Up", position: 0 });
    tx.objectStore("sets").put({ id: "e2e-hr-old-s0", workout_exercise_id: "e2e-hr-old-we", set_no: 1, reps: old.reps, weight: old.weight, is_warmup: false, rir: null, completed_at: before.toISOString() });
    tx.objectStore("workouts").put({ id: "e2e-hr", started_at: start.toISOString(), ended_at: new Date(start.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-hr-we", workout_id: "e2e-hr", exercise_id: "3_4_Sit-Up", position: 0 });
    sets.forEach((s, i) =>
      tx.objectStore("sets").put({ id: `e2e-hr-s${i}`, workout_exercise_id: "e2e-hr-we", set_no: i + 1, reps: s.reps, weight: s.weight, is_warmup: false, rir: null, completed_at: start.toISOString() }),
    );
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, { old, sets });
  await page.goto("/history/e2e-hr");
  await page.waitForLoadState("networkidle");
}

// True when the two boxes share a horizontal band (same visual line).
function sameLine(a: { y: number; height: number }, b: { y: number; height: number }) {
  return a.y < b.y + b.height && b.y < a.y + a.height;
}

for (const [label, viewport] of [
  ["390px", { width: 390, height: 844 }],
  ["desktop", { width: 1280, height: 900 }],
] as const) {
  test.describe(`record badges at ${label}`, () => {
    test.use({ viewport });

    test("badges sit on the right of the set row, on the weight and reps line", async ({ page }) => {
      await seed(page);
      const card = page.getByRole("region", { name: "3/4 Sit-Up" });
      const badges = card.getByRole("list", { name: "Records" });
      await expect(badges).toHaveCount(1);
      await expect(badges.getByText("Weight", { exact: true })).toBeVisible();
      await expect(badges.getByText("Volume", { exact: true })).toBeVisible();

      const text = card.getByText("10kg × 5");
      const t = (await text.boundingBox())!;
      const b = (await badges.boundingBox())!;
      const c = (await card.boundingBox())!;
      expect(sameLine(t, b)).toBe(true);
      // Badges are to the right of the weight and reps and inside the card.
      expect(b.x).toBeGreaterThan(t.x + t.width);
      expect(b.x + b.width).toBeLessThanOrEqual(c.x + c.width);

      // The set without a record has no badges.
      await expect(card.getByText("6kg × 5")).toBeVisible();

      // No horizontal page scroll.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);

      // Edit mode: both inputs fit beside the badges without overlapping them.
      await page.getByRole("button", { name: "Edit" }).click();
      await expect(card.getByRole("textbox")).toHaveCount(4);
      const reps = (await card.getByRole("textbox").nth(1).boundingBox())!;
      const be = (await badges.boundingBox())!;
      expect(sameLine(reps, be)).toBe(true);
      expect(reps.x + reps.width).toBeLessThanOrEqual(be.x);
      expect(be.x + be.width).toBeLessThanOrEqual(c.x + c.width);
      await page.getByRole("button", { name: "Done" }).click();
      await expect(card.getByRole("textbox")).toHaveCount(0);
    });
  });
}

// Widest real case. Weight and Reps can never both land on one set (a weight
// record needs a new heaviest weight, a reps record needs an earlier set at that
// same weight) and 1RM is hidden, so two badges is the most a set shows. Long
// weight values plus two badges must still fit at 390px, read-only and editing.
test.describe("record badges with long weights at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("badges wrap and nothing overlaps or overflows, in view and edit mode", async ({ page }) => {
    // 142.5 x 12 beats 140 on weight and the 1400 session volume; 140 x 11 beats 140 x 10 on reps.
    await seed(page, { reps: 10, weight: 140 }, [{ reps: 12, weight: 142.5 }, { reps: 11, weight: 140 }]);
    const card = page.getByRole("region", { name: "3/4 Sit-Up" });
    const lists = card.getByRole("list", { name: "Records" });
    await expect(lists).toHaveCount(2);
    const first = lists.nth(0);
    await expect(first.getByText("Weight", { exact: true })).toBeVisible();
    await expect(first.getByText("Volume", { exact: true })).toBeVisible();
    await expect(lists.nth(1).getByText("Reps", { exact: true })).toBeVisible();

    async function checkFits(mode: "view" | "edit") {
      const c = (await card.boundingBox())!;
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${mode}: page overflow`).toBeLessThanOrEqual(0);
      for (const row of await card.locator("li:has(> ul[aria-label='Records'])").all()) {
        const r = (await row.boundingBox())!;
        expect(r.x, `${mode}: row inside card`).toBeGreaterThanOrEqual(c.x);
        expect(r.x + r.width, `${mode}: row inside card`).toBeLessThanOrEqual(c.x + c.width);
        const b = (await row.getByRole("list", { name: "Records" }).boundingBox())!;
        expect(b.x + b.width, `${mode}: badges inside row`).toBeLessThanOrEqual(r.x + r.width);
        for (const chip of await row.getByRole("list", { name: "Records" }).getByRole("listitem").all()) {
          const k = (await chip.boundingBox())!;
          expect(k.x + k.width, `${mode}: badge inside card`).toBeLessThanOrEqual(c.x + c.width);
        }
        // The weight and reps (text or inputs) end before the badges begin.
        const left = mode === "edit" ? row.getByRole("textbox").last() : row.getByText(/kg ×/);
        const l = (await left.boundingBox())!;
        expect(l.x + l.width, `${mode}: no overlap`).toBeLessThanOrEqual(b.x);
      }
    }

    await checkFits("view");

    await page.getByRole("button", { name: "Edit" }).click();
    await expect(card.getByRole("textbox")).toHaveCount(4);
    await checkFits("edit");
    // Beside the inputs the two badges wrap onto two lines instead of overflowing.
    const chips = first.getByRole("listitem");
    const top = (await chips.nth(0).boundingBox())!;
    const bottom = (await chips.nth(1).boundingBox())!;
    expect(bottom.y).toBeGreaterThan(top.y);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(card.getByRole("textbox")).toHaveCount(0);
  });
});
