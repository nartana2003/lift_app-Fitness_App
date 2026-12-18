import { test, expect, type Page } from "@playwright/test";

// Next-session suggestion on the live workout card, read from the last sessions.
// Seeds finished bench sessions (and optionally a running lighter week) plus an
// in-progress workout straight into IndexedDB, then opens /workout.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

type Seed = { sessions: { daysAgo: number; reps: number; weight: number }[]; lighterWeight?: number };

async function seed(page: Page, data: Seed) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift")))
    .toBe(true);
  await page.evaluate(
    async ({ bench, data }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const tx = db.transaction(["active", "workouts", "workout_exercises", "sets", "meta"], "readwrite");
      const day = 864e5;
      data.sessions.forEach(({ daysAgo, reps, weight }, i) => {
        const at = new Date(Date.now() - daysAgo * day).toISOString();
        tx.objectStore("workouts").put({ id: `e2e-prog-w${i}`, started_at: at, ended_at: at, notes: null, routine_id: null });
        tx.objectStore("workout_exercises").put({ id: `e2e-prog-we${i}`, workout_id: `e2e-prog-w${i}`, exercise_id: bench, position: 0 });
        for (const n of [1, 2, 3]) {
          tx.objectStore("sets").put({
            id: `e2e-prog-s${i}-${n}`,
            workout_exercise_id: `e2e-prog-we${i}`,
            set_no: n,
            reps,
            weight,
            is_warmup: false,
            rir: null,
            completed_at: at,
          });
        }
      });
      if (data.lighterWeight !== undefined) {
        tx.objectStore("meta").put({
          key: "plateau_fix_applied",
          value: {
            [bench]: {
              kind: "deload",
              headline: "Take a lighter week",
              applied_at: new Date(Date.now() - day).toISOString(),
              until: new Date(Date.now() + 6 * day).toISOString(),
              deload_percent: 60,
              deload_weight: data.lighterWeight,
            },
          },
        });
      }
      const blank = (id: string) => ({ id, reps: "", weight: "", is_warmup: false, rir: null, done: false });
      tx.objectStore("active").put({
        key: "active",
        id: "e2e-prog-live",
        started_at: new Date().toISOString(),
        routine_id: null,
        name: null,
        exercises: [{ id: "e2e-prog-card", exercise_id: bench, sets: [blank("a"), blank("b"), blank("c")], target_reps: "8-12" }],
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { bench: BENCH, data },
  );
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Expand / }).click(); // the card starts collapsed
}

test("two missed sessions in a row suggest a lighter weight, and no effort prompt shows by default", async ({ page }) => {
  await seed(page, { sessions: [{ daysAgo: 7, reps: 7, weight: 80 }, { daysAgo: 3, reps: 7, weight: 80 }] });

  await expect(page.getByText("Last time: 3×7 @ 80kg")).toBeVisible();
  await expect(page.getByText("Suggestion", { exact: true })).toBeVisible();
  const use = page.getByRole("button", { name: "Use suggestion: 3×8 @ 75kg" });
  await expect(use).toBeVisible();
  await use.click();
  await expect(page.getByRole("textbox").first()).toHaveValue("75");
  // Applied: the suggestion card is gone.
  await expect(use).toHaveCount(0);
  await expect(page.getByText("Suggestion", { exact: true })).toHaveCount(0);

  // Rate effort is off by default: ticking a set asks nothing.
  await page.getByRole("button", { name: "Complete set" }).first().click();
  await expect(page.getByRole("button", { name: "Undo set" })).toHaveCount(1);
  await expect(page.getByText("How many more reps could you have done?")).toHaveCount(0);
});

test("one missed session holds the weight", async ({ page }) => {
  await seed(page, { sessions: [{ daysAgo: 7, reps: 10, weight: 80 }, { daysAgo: 3, reps: 7, weight: 80 }] });
  await expect(page.getByRole("button", { name: "Use suggestion: 3×8 @ 80kg" })).toBeVisible();
});

test("a miss in 2 of the last 3 sessions suggests a lighter weight, one miss in 3 holds", async ({ page }) => {
  await seed(page, {
    sessions: [
      { daysAgo: 9, reps: 7, weight: 80 },
      { daysAgo: 6, reps: 9, weight: 80 },
      { daysAgo: 3, reps: 7, weight: 80 },
    ],
  });
  await expect(page.getByRole("button", { name: "Use suggestion: 3×8 @ 75kg" })).toBeVisible();

  await seed(page, {
    sessions: [
      { daysAgo: 9, reps: 9, weight: 80 },
      { daysAgo: 6, reps: 10, weight: 80 },
      { daysAgo: 3, reps: 7, weight: 80 },
    ],
  });
  await expect(page.getByRole("button", { name: "Use suggestion: 3×8 @ 80kg" })).toBeVisible();
});

test("back after time off starts lighter: 95% after 2 weeks, 90% after 4, 80% after 8", async ({ page }) => {
  await seed(page, { sessions: [{ daysAgo: 15, reps: 10, weight: 100 }] });
  await expect(page.getByText("Last time: 3×10 @ 100kg")).toBeVisible();
  const ninetyFive = page.getByRole("button", { name: "Use suggestion: 3×8 @ 95kg" });
  await expect(ninetyFive).toBeVisible();
  await ninetyFive.click();
  await expect(page.getByRole("textbox").first()).toHaveValue("95");

  await seed(page, { sessions: [{ daysAgo: 30, reps: 10, weight: 100 }] });
  await expect(page.getByRole("button", { name: "Use suggestion: 3×8 @ 90kg" })).toBeVisible();

  await seed(page, { sessions: [{ daysAgo: 60, reps: 10, weight: 100 }] });
  await expect(page.getByRole("button", { name: "Use suggestion: 3×8 @ 80kg" })).toBeVisible();
});

test("a suggestion equal to last session is labelled Repeat last session and still fills the sets", async ({ page }) => {
  await seed(page, { sessions: [{ daysAgo: 3, reps: 8, weight: 60 }], lighterWeight: 60 });

  await expect(page.getByText("Last time: 3×8 @ 60kg")).toBeVisible();
  await expect(page.getByText("Repeat last session", { exact: true })).toBeVisible();
  await expect(page.getByText("Suggestion", { exact: true })).toHaveCount(0);
  const repeat = page.getByRole("button", { name: "Repeat last session: 3×8 @ 60kg" });
  await expect(repeat).toBeVisible();
  await repeat.click();
  await expect(page.getByRole("textbox").first()).toHaveValue("60");
  await expect(page.getByRole("textbox").nth(1)).toHaveValue("8");
  await expect(repeat).toHaveCount(0);
  await expect(page.getByText("Repeat last session", { exact: true })).toHaveCount(0);
});

test("after the first set is logged, the suggestion shrinks to one grey line with no Use button", async ({ page }) => {
  await seed(page, { sessions: [{ daysAgo: 7, reps: 7, weight: 80 }, { daysAgo: 3, reps: 7, weight: 80 }] });

  const use = page.getByRole("button", { name: "Use suggestion: 3×8 @ 75kg" });
  await expect(use).toBeVisible();
  await expect(page.getByText("Suggested 3×8 @ 75kg")).toHaveCount(0);

  // Log the first set at a different weight than suggested, without tapping Use.
  await page.getByRole("textbox").first().fill("80");
  await page.getByRole("textbox").nth(1).fill("6");
  await page.getByRole("button", { name: "Complete set" }).first().click();
  await expect(page.getByRole("button", { name: "Undo set" })).toHaveCount(1);

  await expect(use).toHaveCount(0);
  await expect(page.getByText("Suggestion", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Suggested 3×8 @ 75kg")).toBeVisible();
  await expect(page.getByText("Last time: 3×7 @ 80kg")).toBeVisible();
});
