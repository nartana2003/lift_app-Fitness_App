import { test, expect, type Page } from "@playwright/test";

// History detail: each set that earned records carries one combined badge with
// the gains over the old best. It stays on one line, is vertically centred in
// the row, right-aligned and flush with the row padding, so badges line up down
// the card. When the row is too narrow (edit mode at 390px with long weights)
// it drops to its own right-aligned line. All local.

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

async function startEdit(page: Page) {
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
}

type Box = { x: number; y: number; width: number; height: number };
// The row padding is px-2 (8px).
const PAD = 8;
// In Edit the right padding holds the remove button (pr-10).
const EDIT_PAD = 40;

// True when the two boxes share a horizontal band (same visual line).
function sameLine(a: { y: number; height: number }, b: { y: number; height: number }) {
  return a.y < b.y + b.height && b.y < a.y + a.height;
}

async function box(l: import("@playwright/test").Locator): Promise<Box> {
  return (await l.boundingBox())!;
}

for (const [label, viewport] of [
  ["390px", { width: 390, height: 844 }],
  ["desktop", { width: 1280, height: 900 }],
] as const) {
  test.describe(`record badge at ${label}`, () => {
    test.use({ viewport });

    test("one badge per set, on one line, centred and flush right in the row", async ({ page }) => {
      await seed(page);
      const card = page.getByRole("region", { name: "3/4 Sit-Up" });
      const badge = card.getByText("+2kg · +10kg vol");
      await expect(badge).toHaveCount(1);
      await expect(badge).toBeVisible();
      // The set without a record has no badge.
      await expect(card.getByText("6kg × 5")).toBeVisible();
      await expect(card.getByText(/Records:/)).toHaveCount(1);

      const text = await box(card.getByText("10kg × 5"));
      const b = await box(badge);
      const row = await box(card.getByRole("listitem").filter({ hasText: "+2kg · +10kg vol" }));
      expect(sameLine(text, b)).toBe(true);
      // One line: no taller than a single line of 11px text plus its padding and border.
      expect(b.height).toBeLessThan(26);
      // Vertically centred in the row.
      expect(Math.abs(b.y + b.height / 2 - (row.y + row.height / 2))).toBeLessThanOrEqual(1);
      // Right of the weight and reps, flush with the row padding.
      expect(b.x).toBeGreaterThan(text.x + text.width);
      expect(Math.abs(row.x + row.width - PAD - (b.x + b.width))).toBeLessThanOrEqual(1);

      // No horizontal page scroll.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);

      // Edit mode: on desktop the badge stays beside the inputs; at 390px it no
      // longer fits, so it drops below them as a whole. Either way it stays flush right.
      await startEdit(page);
      await expect(card.getByRole("textbox")).toHaveCount(4);
      const reps = await box(card.getByRole("textbox").nth(1));
      const be = await box(badge);
      const re = await box(card.getByRole("listitem").filter({ hasText: "+2kg · +10kg vol" }));
      if (label === "desktop") {
        expect(sameLine(reps, be)).toBe(true);
        expect(reps.x + reps.width).toBeLessThanOrEqual(be.x);
      } else {
        expect(be.y).toBeGreaterThanOrEqual(reps.y + reps.height);
      }
      expect(be.height).toBeLessThan(26);
      expect(Math.abs(re.x + re.width - EDIT_PAD - (be.x + be.width))).toBeLessThanOrEqual(1);
      await page.locator("header").getByRole("button", { name: "Done" }).click();
      await expect(card.getByRole("textbox")).toHaveCount(0);
    });
  });
}

// Widest real case. Weight and Reps can never both land on one set (a weight
// record needs a new heaviest weight, a reps record needs an earlier set at that
// weight or heavier) and 1RM is hidden, so weight plus volume is the widest badge.
test.describe("record badges with long weights at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("badges line up on the right; beside the inputs they drop to their own line", async ({ page }) => {
    // 142.5 x 12 beats 140 on weight and the 1400 session volume; 140 x 13 beats 142.5 x 12 on reps.
    await seed(page, { reps: 10, weight: 140 }, [{ reps: 12, weight: 142.5 }, { reps: 13, weight: 140 }]);
    const card = page.getByRole("region", { name: "3/4 Sit-Up" });
    const first = card.getByText("+2.5kg · +310kg vol");
    const second = card.getByText("+1 rep");
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    const rows = [card.getByRole("listitem").filter({ hasText: "+2.5kg · +310kg vol" }), card.getByRole("listitem").filter({ hasText: "+1 rep" })];

    async function checkFits(mode: "view" | "edit") {
      const c = await box(card);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${mode}: page overflow`).toBeLessThanOrEqual(0);
      const rights: number[] = [];
      for (const [i, badge] of [first, second].entries()) {
        const r = await box(rows[i]);
        const b = await box(badge);
        expect(r.x, `${mode}: row inside card`).toBeGreaterThanOrEqual(c.x);
        expect(r.x + r.width, `${mode}: row inside card`).toBeLessThanOrEqual(c.x + c.width);
        expect(b.height, `${mode}: badge on one line`).toBeLessThan(26);
        expect(Math.abs(r.x + r.width - (mode === "edit" ? EDIT_PAD : PAD) - (b.x + b.width)), `${mode}: badge flush right`).toBeLessThanOrEqual(1);
        rights.push(b.x + b.width);
        // The weight and reps (text or inputs) never overlap the badge.
        const left = await box(mode === "edit" ? rows[i].getByRole("textbox").last() : rows[i].getByText(/kg ×/));
        expect(left.x + left.width <= b.x || b.y >= left.y + left.height, `${mode}: no overlap`).toBe(true);
      }
      // The badges line up down the card.
      expect(Math.abs(rights[0] - rights[1])).toBeLessThanOrEqual(1);
    }

    await checkFits("view");

    await startEdit(page);
    await expect(card.getByRole("textbox")).toHaveCount(4);
    await checkFits("edit");
    // The wide badge no longer fits beside the inputs, so it drops below them as a whole.
    const inputs = await box(rows[0].getByRole("textbox").last());
    const b = await box(first);
    expect(b.y).toBeGreaterThanOrEqual(inputs.y + inputs.height);
    await page.locator("header").getByRole("button", { name: "Done" }).click();
    await expect(card.getByRole("textbox")).toHaveCount(0);
  });
});

// Compact cards: a 3-set card is short, set rows are 34px and a badge does not grow its row.
test.describe("compact exercise card at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a card with 3 sets is under 200px tall with no horizontal overflow", async ({ page }) => {
    await seed(page, { reps: 5, weight: 8 }, [{ reps: 5, weight: 10 }, { reps: 5, weight: 6 }, { reps: 5, weight: 6 }]);
    const card = page.getByRole("region", { name: "3/4 Sit-Up" });
    await expect(card.getByText("+2kg · +10kg vol")).toBeVisible();
    expect((await box(card)).height).toBeLessThan(200);
    const rows = card.getByRole("listitem");
    await expect(rows).toHaveCount(3);
    for (let i = 0; i < 3; i++) expect((await box(rows.nth(i))).height).toBeLessThanOrEqual(34.5);
    expect((await box(card.getByRole("img", { name: "3/4 Sit-Up" }))).width).toBeLessThanOrEqual(44.5);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
