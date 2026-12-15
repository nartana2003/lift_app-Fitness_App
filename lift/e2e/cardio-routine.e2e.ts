import { test, expect, type Page } from "@playwright/test";

// A routine keeps cardio as minutes, not sets x reps: the editor has a minutes
// box, an older 3 x 8-12 cardio entry reads as 20 min, starting the routine gives
// one empty cardio row with the minutes as its placeholder, and saving a finished
// workout as a routine uses the minutes done.

const BIKE = "Recumbent_Bike";
const NAME = "Recumbent Bike";
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

const put = (page: Page, store: string, rows: object[]) =>
  page.evaluate(
    ([s, r]) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("lift");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(s as string, "readwrite");
          for (const row of r as object[]) tx.objectStore(s as string).put(row);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    [store, rows] as const,
  );

/** A routine saved before this change: the bike still says 3 x 8-12. */
async function seedOldRoutine(page: Page) {
  await put(page, "routines", [{ id: "r-mix", name: "Mixed day", day_label: null, source: "manual", kind: "routine", source_url: null, platform: null, thumbnail_url: null, creator: null, notes: null, created_at: new Date().toISOString() }]);
  await put(page, "routine_exercises", [
    { id: "re-bike", routine_id: "r-mix", exercise_id: BIKE, position: 0, target_sets: 3, target_reps: "8-12" },
    { id: "re-bench", routine_id: "r-mix", exercise_id: BENCH, position: 1, target_sets: 3, target_reps: "8-12" },
  ]);
}

test("edit a routine's cardio minutes and start it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await seedOldRoutine(page);

  await page.goto("/routines/r-mix");
  await page.waitForLoadState("networkidle");
  const minutes = page.getByLabel(`Minutes for ${NAME}`);
  await expect(minutes).toHaveValue("20");
  // Only the bench keeps sets and reps.
  await expect(page.getByText("Sets", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Reps", { exact: true })).toHaveCount(1);
  await minutes.fill("35");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).not.toHaveURL(/\/routines\/r-mix/);

  await page.goto("/routines/r-mix");
  await page.waitForLoadState("networkidle");
  await expect(minutes).toHaveValue("35");

  await page.goto("/exercises?view=routines");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page).toHaveURL(/\/workout/);
  await page.getByRole("button", { name: `Expand ${NAME}` }).click();
  const time = page.getByLabel("Time, set 1", { exact: true });
  await expect(time).toHaveValue("");
  await expect(time).toHaveAttribute("placeholder", "35:00");
  await expect(page.getByRole("button", { name: "Complete set" })).toHaveCount(1);
});

test("saving a finished workout as a routine keeps the minutes done", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await put(page, "active", [
    {
      key: "active",
      id: "w-live",
      started_at: new Date().toISOString(),
      routine_id: null,
      name: null,
      exercises: [{ id: "card-bike", exercise_id: BIKE, sets: [{ id: "set-1", reps: "", weight: "", is_warmup: false, rir: null, done: false }] }],
    },
  ]);
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: `Expand ${NAME}` }).click();
  const time = page.getByLabel("Time, set 1", { exact: true });
  await time.fill("2500");
  await time.blur();
  await page.getByRole("button", { name: "Complete set" }).click();
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Save workout" }).click();
  await expect(page.getByRole("button", { name: "Finish" })).toHaveCount(0);

  await page.goto("/history/w-live");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Save as routine" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: NAME }).filter({ hasText: "25 min" })).toBeVisible();
  await page.getByPlaceholder("Routine name").fill("Ride");
  await page.getByRole("button", { name: "Save routine" }).click();
  await expect(page.getByRole("heading", { name: "Save as routine" })).toHaveCount(0);
});

// A workout read from a post: cardio is reviewed and saved as minutes. The AI
// answer is mocked on the app's own origin; nothing leaves the app.
const POSTS = [
  ["TikTok", "https://www.tiktok.com/@coach/video/123"],
  ["Instagram", "https://www.instagram.com/reel/abc123/"],
] as const;

const answer = {
  name: "Bike and bench",
  notes: null,
  exercises: [
    { exercise_id: BIKE, name: NAME, muscle_groups: ["Quads"], equipment: "Machine/Cable", target_sets: 1, target_reps: "15 min" },
    { exercise_id: BENCH, name: "Barbell Bench Press - Medium Grip", muscle_groups: ["Chest"], equipment: "Barbell", target_sets: 3, target_reps: "8" },
  ],
};

for (const [platform, link] of POSTS) {
  test(`a ${platform} import keeps cardio as minutes`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/api/ai/social-import", (route) => route.fulfill({ json: answer }));
    await page.route("**/api/social/import", (route) => route.fulfill({ json: { manual: true } }));

    await page.goto(`/save?url=${encodeURIComponent(link)}`);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Caption").fill("15 min on the bike, then 3x8 bench");
    await page.getByRole("button", { name: "Read workout" }).click();

    const minutes = page.getByLabel(`Minutes for ${NAME}`);
    await expect(minutes).toHaveValue("15");
    await expect(page.getByLabel(`Sets for ${NAME}`)).toHaveCount(0);
    await expect(page.getByLabel("Sets for Barbell Bench Press - Medium Grip")).toHaveValue("3");
    await minutes.fill("25");
    await page.getByRole("button", { name: "Save routine" }).click();
    await expect(page.getByRole("status")).toContainText("Bike and bench");

    await page.goto("/exercises?view=routines");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(page).toHaveURL(/\/workout/);
    await page.getByRole("button", { name: `Expand ${NAME}` }).click();
    await expect(page.getByLabel("Time, set 1", { exact: true })).toHaveAttribute("placeholder", "25:00");
  });
}
