import { test, expect, type Page } from "@playwright/test";

// The live workout's suggestion box and the Stalled lifts card on Progress say the same thing.
// Seeds seven finished sessions (nothing improved for 4 weeks) and a running workout into IndexedDB.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const PUSHUP = "Pushups";

async function seed(page: Page, exercise: string, reps: number, weight: number, { target = "8-12", routine }: { target?: string | null; routine?: string } = {}) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ({ exercise, reps, weight, target, routine }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const tx = db.transaction(["workouts", "workout_exercises", "sets", "active", "routines", "routine_exercises"], "readwrite");
      [45, 38, 31, 24, 17, 10, 3].forEach((days, i) => {
        const at = new Date(Date.now() - days * 864e5).toISOString();
        const w = `e2e-stall-${i}`;
        tx.objectStore("workouts").put({ id: w, started_at: at, ended_at: at, notes: null, routine_id: null });
        tx.objectStore("workout_exercises").put({ id: `${w}-e`, workout_id: w, exercise_id: exercise, position: 0 });
        for (const n of [1, 2, 3])
          tx.objectStore("sets").put({ id: `${w}-s${n}`, workout_exercise_id: `${w}-e`, set_no: n, reps, weight, is_warmup: false, rir: null, completed_at: at });
      });
      if (routine) {
        tx.objectStore("routines").put({ id: "e2e-stall-r", name: "Strength", day_label: null, source: "manual", kind: "routine", source_url: null, platform: null, thumbnail_url: null, creator: null, notes: null, created_at: new Date().toISOString() });
        tx.objectStore("routine_exercises").put({ id: "e2e-stall-re", routine_id: "e2e-stall-r", exercise_id: exercise, position: 0, target_sets: 3, target_reps: routine });
      }
      tx.objectStore("active").put({
        key: "active",
        id: "e2e-stall-live",
        started_at: new Date().toISOString(),
        routine_id: null,
        name: null,
        exercises: [{ id: "e2e-stall-card", exercise_id: exercise, sets: ["a", "b", "c"].map((id) => ({ id, reps: "", weight: "", is_warmup: false, rir: null, done: false })), ...(target ? { target_reps: target } : {}) }],
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { exercise, reps, weight, target, routine },
  );
}

async function openWorkout(page: Page) {
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Expand / }).click(); // the card starts collapsed
}

async function openStalled(page: Page) {
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  return page.locator("section").filter({ has: page.getByRole("heading", { name: "Stalled lifts" }) });
}

const anyUse = (page: Page) => page.getByRole("button", { name: /^(Use suggestion|Repeat last session)/ });

test("a 4 week stall shows the same advice in the workout and on Progress", async ({ page }) => {
  const advice = "Try a different rep range, or swap in a close variation for a few weeks.";
  await seed(page, BENCH, 10, 80);
  await openWorkout(page);
  await expect(page.getByText("Stalled for 4 weeks")).toBeVisible();
  await expect(page.getByText(advice)).toBeVisible();
  await expect(anyUse(page)).toHaveCount(0);

  const card = await openStalled(page);
  await expect(card.getByText(/^4 weeks · best 106\.7kg est\. 1RM · 5 sessions$/)).toBeVisible();
  await expect(card.getByText(advice)).toBeVisible();
  await expect(card.getByRole("button", { name: "Get recommended fix" })).toBeVisible();

  // Logging a set clears the box.
  await openWorkout(page);
  await page.getByRole("textbox").first().fill("80");
  await page.getByRole("textbox").nth(1).fill("10");
  await page.getByRole("button", { name: "Complete set" }).first().click();
  await expect(page.getByRole("button", { name: "Undo set" })).toHaveCount(1);
  await expect(page.getByText("Stalled for 4 weeks")).toHaveCount(0);
});

test("hiding the lift on Progress brings the usual suggestion back", async ({ page }) => {
  await seed(page, BENCH, 10, 80);
  const card = await openStalled(page);
  await card.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(card).toHaveCount(0);
  await openWorkout(page);
  await expect(page.getByRole("button", { name: "Use suggestion: 3×11 @ 80kg" })).toBeVisible();
  await expect(page.getByText(/^Stalled for/)).toHaveCount(0);
});

test("a stalled bodyweight lift is judged by reps in both places", async ({ page }) => {
  const advice = "Try a harder variation, or a different rep range, for a few weeks.";
  await seed(page, PUSHUP, 9, 0);
  await openWorkout(page);
  await expect(page.getByText("Stalled for 4 weeks")).toBeVisible();
  await expect(page.getByText(advice)).toBeVisible();

  const card = await openStalled(page);
  await expect(card.getByText("4 weeks · best 9 reps · 5 sessions")).toBeVisible();
  await expect(card.getByText(advice)).toBeVisible();
});

test("missed reps: the workout drops the weight and Progress gives the same reason", async ({ page }) => {
  await seed(page, BENCH, 7, 80);
  await openWorkout(page);
  await expect(page.getByRole("button", { name: "Use suggestion: 3×8 @ 75kg" })).toBeVisible();
  await expect(page.getByText(/^Stalled for/)).toHaveCount(0);

  const card = await openStalled(page);
  await expect(card.getByText("Missed 8 reps in 3 of the last 3 sessions. Drop to 75kg and rebuild.")).toBeVisible();
  await expect(card.getByText(/Try a different rep range/)).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Get recommended fix" })).toHaveCount(0);
});

test("a lift added to an empty workout uses its routine's rep target in both places", async ({ page }) => {
  await seed(page, BENCH, 5, 100, { target: null, routine: "3-5" });
  await openWorkout(page);
  await expect(page.getByRole("button", { name: "Use suggestion: 3×3 @ 102.5kg" })).toBeVisible();
  const card = await openStalled(page);
  await expect(card.getByText("Hit 5 on every set. Go up to 102.5kg.")).toBeVisible();
});

test("with Workout suggestions off, Progress keeps its own advice", async ({ page }) => {
  await seed(page, BENCH, 7, 80);
  await page.goto("/profile");
  await page.getByRole("button", { name: /Preferences/ }).click();
  const toggle = page.getByRole("switch", { name: "Workout suggestions" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const card = await openStalled(page);
  await expect(card.getByText("Try a different rep range, or swap in a close variation for a few weeks.")).toBeVisible();
  await expect(card.getByText(/Drop to/)).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Get recommended fix" })).toBeVisible();
});
