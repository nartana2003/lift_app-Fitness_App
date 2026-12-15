import { test, expect, type Page } from "@playwright/test";

// Quick log cardio: a preview with Time and Km to check, then a cardio set on the
// live workout. The e2e build has no AI key, so the first tests drive the real
// route (503) and the rule-based fallback; the last one stubs the AI answer.

const NAME = "Recumbent Bike";

async function openQuickLog(page: Page, text: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Start Workout" }).click();
  await expect(page).toHaveURL(/\/workout/);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Quick log" }).click();
  await page.getByLabel("Quick log text").fill(text);
  await page.getByRole("button", { name: "Preview" }).click();
}

const preview = (page: Page) => page.getByRole("list", { name: "Parsed sets" });

test("no key: bike 20 minutes 6 km previews Time and Km, then adds a cardio set that survives a reload", async ({ page }) => {
  await openQuickLog(page, "bike 20 minutes 6 km");
  await expect(preview(page).getByText(NAME)).toBeVisible();
  await expect(preview(page).getByText("Time 20:00, Km 6.0")).toBeVisible();
  await page.getByRole("button", { name: "Log 1 exercise" }).click();
  await expect(preview(page)).toHaveCount(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: `Expand ${NAME}` }).click();
  await expect(page.getByLabel("Time, set 1", { exact: true })).toHaveValue("20:00");
  await expect(page.getByLabel("Km, set 1")).toHaveValue("6");
});

test("no key: sets x reps on a bike asks for the time", async ({ page }) => {
  await openQuickLog(page, "bike 3x10");
  await expect(preview(page).getByText("No time given")).toBeVisible();
  await expect(page.getByRole("button", { name: "Log 0 exercises" })).toBeDisabled();
  await page.getByLabel(`Time for ${NAME}`).fill("15:00");
  await page.getByRole("button", { name: "Log 1 exercise" }).click();
  await page.getByRole("button", { name: `Expand ${NAME}` }).click();
  await expect(page.getByLabel("Time, set 1", { exact: true })).toHaveValue("15:00");
});

test("no key: a strength line still says quick log is not available", async ({ page }) => {
  await openQuickLog(page, "bench 3x8 at 60");
  await expect(page.getByText("Quick log is not available right now.")).toBeVisible();
});

test("with the AI answer: miles arrive as km and the cardio set is added", async ({ page }) => {
  await page.route("**/api/ai/parse-log", (route) =>
    route.fulfill({
      json: {
        exercises: [
          {
            name: "ran",
            exercise_id: "Running_Treadmill",
            confidence: "high",
            alternates: [],
            sets: [{ reps: 0, weight_kg: null, duration_sec: 1500, distance_km: 4.83 }],
            source: "ai",
          },
        ],
        unit: "kg",
        adjusted: 0,
      },
    }),
  );
  await openQuickLog(page, "ran 3 miles in 25 minutes");
  await expect(preview(page).getByText("Time 25:00, Km 4.83")).toBeVisible();
  await page.getByRole("button", { name: "Log 1 exercise" }).click();
  await page.getByRole("button", { name: "Expand Running, Treadmill" }).click();
  await expect(page.getByLabel("Time, set 1", { exact: true })).toHaveValue("25:00");
});
