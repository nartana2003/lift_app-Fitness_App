import { test, expect, type Page } from "@playwright/test";

// Cardio logging (approved mockup B3): a cardio card has Time and Km columns,
// the stopwatch's play control sits inside the time box, the time is
// timestamp-based (survives a reload), the time can be typed by hand, km is
// optional, ticking starts no rest timer, cardio PRs show in the toast and in
// the workout's history, and a stopwatch running at Finish saves its set.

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

const BIKE = "Recumbent_Bike";
const NAME = "Recumbent Bike";

/** Last week's bike session: 20:00 and 4 km (5:00 /km). */
async function seedLastSession(page: Page) {
  const at = new Date(Date.now() - 7 * 864e5);
  await put(page, "workouts", [{ id: "w-old", started_at: at.toISOString(), ended_at: new Date(at.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null }]);
  await put(page, "workout_exercises", [{ id: "we-old", workout_id: "w-old", exercise_id: BIKE, position: 0 }]);
  await put(page, "sets", [{ id: "s-old", workout_exercise_id: "we-old", set_no: 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: at.toISOString(), duration_sec: 1200, distance_km: 4 }]);
}

async function seedActive(page: Page) {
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
}

test("cardio card: stopwatch in the time box, typed time, km, PR toast, no rest timer, history shows time and distance", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await seedLastSession(page);
  await seedActive(page);
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: `Expand ${NAME}` }).click();
  await expect(page.getByText("Last time: 20:00, 4 km")).toBeVisible();
  await expect(page.getByText("Time", { exact: true })).toBeVisible();
  await expect(page.getByText("Km", { exact: true })).toBeVisible();
  await expect(page.getByText("Reps", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Complete set" })).toHaveCount(1);

  // Play inside the time box: the box turns black and shows the running time.
  const play = page.getByRole("button", { name: "Start timer, set 1" });
  const playBox = (await play.boundingBox())!;
  expect(playBox.width).toBeGreaterThanOrEqual(44);
  expect(playBox.height).toBeGreaterThanOrEqual(44);
  await play.click();
  const stop = page.getByRole("button", { name: "Stop timer, set 1" });
  await expect(stop).toHaveAttribute("aria-pressed", "true");
  await page.clock.fastForward("02:05");
  await expect(page.getByRole("timer", { name: "Time, set 1, running" })).toHaveText(/2:0[5-6]/);

  // Timestamp-based: a reload keeps it running from the same start.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("timer", { name: "Time, set 1, running" })).toBeVisible();
  await page.clock.fastForward("01:00");
  await expect(page.getByRole("timer")).toHaveText(/3:0[5-7]/);

  await page.getByRole("button", { name: "Stop timer, set 1" }).click();
  const time = page.getByLabel("Time, set 1", { exact: true });
  await expect(time).toHaveValue(/3:0[5-7]/);

  // Typed by hand (keypad digits), and km.
  await time.fill("2500");
  await time.blur();
  await expect(time).toHaveValue("25:00");
  await page.getByLabel("Km, set 1").fill("5.5");

  await page.getByRole("button", { name: "Complete set" }).click();
  await expect(page.getByText("New PR!")).toBeVisible();
  await expect(page.getByText("Longest time · Longest distance · Best pace")).toBeVisible();
  // No rest timer and no effort prompt for cardio.
  await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
  await expect(page.getByText("How many more reps could you have done?")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start timer, set 1" })).toBeDisabled();

  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Save workout" }).click();
  await expect(page.getByRole("button", { name: "Finish" })).toHaveCount(0);

  await page.goto("/history/w-live");
  await page.waitForLoadState("networkidle");
  const card = page.getByRole("region", { name: NAME });
  await expect(card.getByText("Time & distance")).toBeVisible();
  await expect(card.getByText("25:00 · 5.5 km")).toBeVisible();
  await expect(card.getByText("+5:00 · +1.5 km · -0:27 /km")).toBeVisible();
  await expect(page.getByTestId("detail-stats")).toContainText("Records3");

  // Exercise page: Records and History show time and distance.
  await page.goto(`/exercises/${BIKE}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Longest time")).toBeVisible();
  await expect(page.getByText("Best pace")).toBeVisible();
  await expect(page.getByText("4:33 /km")).toBeVisible();
});

test("finishing with the stopwatch running saves its set; the first session sets a baseline with no PR", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await seedActive(page);
  await page.goto("/workout");
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: `Expand ${NAME}` }).click();
  await expect(page.getByText("First time — set a baseline")).toBeVisible();
  await page.getByRole("button", { name: "Start timer, set 1" }).click();
  await page.clock.fastForward("10:00");
  await expect(page.getByRole("timer")).toHaveText(/10:0[0-1]/);

  // Leaving the screen and coming back: the card opens on its own with the timer still running.
  await page.getByRole("button", { name: "Minimise workout" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("link", { name: "Workout in progress" }).click();
  await expect(page.getByRole("button", { name: "Stop timer, set 1" })).toBeVisible();

  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByText(/1 completed sets will be saved\. The running timer is stopped and its set saved\./)).toBeVisible();
  await page.getByRole("button", { name: "Save workout" }).click();
  await expect(page.getByRole("button", { name: "Finish" })).toHaveCount(0);
  await expect(page.getByText("New PR!")).toHaveCount(0);

  await page.goto("/history/w-live");
  await page.waitForLoadState("networkidle");
  const card = page.getByRole("region", { name: NAME });
  await expect(card.getByText(/^10:0[0-2]$/)).toBeVisible();
  await expect(page.getByTestId("detail-stats")).toContainText("Records0");
});
