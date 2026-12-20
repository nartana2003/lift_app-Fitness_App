import { test, expect, type Page } from "@playwright/test";

// Bug: "Start Workout shows Workout in progress when I hit it sometimes". Starting
// writes the active workout before /workout opens, so while the workout screen
// loaded (slow on an iPhone PWA) Home flipped the button to "Workout in progress"
// and a second tap started again. The workout route is delayed here to make
// that window wide, and an observer records any Resume link shown on Home.
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

declare global {
  interface Window {
    __resumeSeen: number;
  }
}

async function home(page: Page) {
  await page.addInitScript(() => {
    window.__resumeSeen = 0;
    new MutationObserver(() => {
      if (location.pathname !== "/") return;
      if ([...document.querySelectorAll("a")].some((a) => a.textContent?.trim() === "Workout in progress")) window.__resumeSeen++;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.route(/\/workout/, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift")))
    .toBe(true);
}

async function seedRoutine(page: Page, planToday: boolean) {
  await page.evaluate(
    async ({ bench, planToday }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const tx = db.transaction(["routines", "routine_exercises", "planned_days"], "readwrite");
      tx.objectStore("routines").put({
        id: "e2e-flash-r",
        name: "E2E Flash Push",
        day_label: null,
        source: "manual",
        kind: "routine",
        source_url: null,
        platform: null,
        thumbnail_url: null,
        creator: null,
        notes: null,
        created_at: new Date().toISOString(),
      });
      tx.objectStore("routine_exercises").put({ id: "e2e-flash-e0", routine_id: "e2e-flash-r", exercise_id: bench, position: 0, target_sets: 3, target_reps: "8-12" });
      if (planToday) {
        tx.objectStore("planned_days").put({
          id: "e2e-flash-day",
          date: today,
          routine_id: "e2e-flash-r",
          status: "planned",
          workout_id: null,
          skip_reason: null,
          skip_note: null,
          moved_to: null,
          moved_from: null,
          created_at: new Date().toISOString(),
        });
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { bench: BENCH, planToday },
  );
  await page.reload();
  await page.waitForLoadState("networkidle");
}

/** Waits for the workout screen and checks Home never showed Resume on the way. */
async function expectWorkoutOpenedWithoutResume(page: Page) {
  await expect(page).toHaveURL(/\/workout$/);
  await expect(page.getByRole("button", { name: "Finish" })).toBeVisible();
  expect(await page.evaluate(() => window.__resumeSeen)).toBe(0);
}

test("Start Workout with no routines: a double tap keeps Start and opens one workout", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await home(page);
  const start = page.getByRole("button", { name: "Start Workout" });
  await start.dblclick();
  await expect(start).toBeDisabled();
  await expect(page.getByRole("link", { name: "Workout in progress" })).toHaveCount(0);
  await expectWorkoutOpenedWithoutResume(page);
  expect(dialogs).toEqual([]);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // Finishing an empty workout returns Home with Start again.
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Save workout" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Start Workout" })).toBeEnabled();
  await expect(page.getByRole("link", { name: "Workout in progress" })).toHaveCount(0);
});

test("the routine planned for today starts on a double tap without a Resume flash or a discard prompt", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await home(page);
  await seedRoutine(page, true);
  await page.evaluate(() => (window.__resumeSeen = 0));
  const start = page.getByRole("button", { name: "Start workout E2E Flash Push" });
  await start.dblclick();
  await expect(start).toBeDisabled();
  await expectWorkoutOpenedWithoutResume(page);
  await expect(page.locator("header").getByText("E2E Flash Push")).toBeVisible();
  expect(dialogs).toEqual([]);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // Minimising keeps the workout: Home offers Resume, as before.
  await page.getByRole("button", { name: "Minimise workout" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Workout in progress" })).toBeVisible();

  // Deleting it returns Home with Start again.
  await page.getByRole("link", { name: "Workout in progress" }).click();
  await expect(page).toHaveURL(/\/workout$/);
  await page.getByRole("button", { name: "Delete workout" }).click();
  await page.getByRole("alertdialog", { name: "Delete this workout?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Start workout E2E Flash Push" })).toBeEnabled();
  await expect(page.getByRole("link", { name: "Workout in progress" })).toHaveCount(0);
});

test("a routine from the Start menu keeps the menu and Start until the workout opens", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await home(page);
  await seedRoutine(page, false);
  await page.evaluate(() => (window.__resumeSeen = 0));
  await page.getByRole("button", { name: "Start Workout" }).click();
  const list = page.getByRole("group", { name: "Start from" });
  await list.getByRole("combobox", { name: "Routine" }).click();
  await list.getByRole("option", { name: /^E2E Flash Push/ }).click();
  const routine = list.getByRole("button", { name: "Start routine" });
  await routine.dblclick();
  await expect(routine).toBeDisabled();
  await expect(list.getByRole("combobox", { name: "Routine" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Start Workout" })).toBeDisabled();
  await expectWorkoutOpenedWithoutResume(page);
  await expect(page.locator("header").getByText("E2E Flash Push")).toBeVisible();
  expect(dialogs).toEqual([]);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Save workout" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Start Workout" })).toBeEnabled();
});

test("Empty workout from the Start menu opens without a Resume flash", async ({ page }) => {
  await home(page);
  await seedRoutine(page, false);
  await page.evaluate(() => (window.__resumeSeen = 0));
  await page.getByRole("button", { name: "Start Workout" }).click();
  await page.getByRole("group", { name: "Start from" }).getByRole("button", { name: /^Empty workout/ }).dblclick();
  await expectWorkoutOpenedWithoutResume(page);
});
