import { test, expect } from "@playwright/test";

// Routines header and menu, all muscle chips, gym day panel, no Home coach card,
// no week label in history, custom exercise and card collapse in a live workout,
// and the single finish sheet. All local; no Supabase or AI key.
const NAME = "Fixes routine";

test("Routines view: title, + in the header, all muscle chips, delete from the three dots", async ({ page }) => {
  await page.goto("/exercises?view=routines");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Routines", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Exercises", exact: true })).toHaveCount(0);

  await page.getByRole("link", { name: "New routine" }).click();
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("Routine name (e.g. Push day)").fill(NAME);
  await page.getByRole("button", { name: "+ Add exercise" }).click();
  await page.getByPlaceholder("Search for exercises").fill("Pushups");
  await page.getByText("Pushups", { exact: true }).first().click();
  await page.getByRole("button", { name: "Add 1 exercise" }).click();
  await page.getByRole("button", { name: "Create routine" }).click();
  await expect(page.getByText(NAME)).toBeVisible();

  // Same muscle row as the Exercises view: Favorites, then every muscle group in the same order.
  // The Exercises view also has a Cardio tab after Favorites (issue #7); it filters by exercise
  // category, not muscle, so it is not on the Routines row.
  const routineChips = await page.getByRole("group", { name: "Filter by muscle" }).getByRole("button").allInnerTexts();
  await page.getByRole("radio", { name: "Exercises" }).click();
  await expect(page.getByPlaceholder("Search for exercises")).toBeVisible();
  const exerciseChips = await page.locator("button[aria-pressed]").allInnerTexts();
  expect(exerciseChips.slice(0, 2)).toEqual(["Favorites", "Cardio"]);
  expect(routineChips).toEqual(["Favorites", ...exerciseChips.slice(2)]);
  expect(routineChips).toHaveLength(17); // Favorites and the 16 muscle groups
  await expect(page.getByRole("heading", { name: "Exercises", exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Routines" }).click();

  // Favorites works on routines too.
  await page.getByRole("button", { name: `Add ${NAME} to favorites` }).click();
  await page.getByRole("group", { name: "Filter by muscle" }).getByRole("button", { name: "Favorites" }).click();
  await expect(page.getByText(NAME)).toBeVisible();
  await page.getByRole("group", { name: "Filter by muscle" }).getByRole("button", { name: "Favorites" }).click();

  await page.getByRole("button", { name: `Options for ${NAME}` }).click();
  await page.getByRole("button", { name: "Delete routine" }).click();
  const confirmCard = page.getByRole("alertdialog", { name: "Delete this routine?" });
  await confirmCard.getByRole("button", { name: "Delete" }).click();
  await expect(confirmCard).toHaveCount(0);
  await expect(page.getByText(NAME)).toHaveCount(0);
});

test("Home: day panel has a Close icon and a Remove from plan button; no Coach card; no week label", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("link", { name: /Build or optimise your split/ })).toHaveCount(0);
  await expect(page.getByText(/^Week of /)).toHaveCount(0);

  await page.locator("[data-day][aria-label*='tap to mark']").first().click();
  const remove = page.getByRole("button", { name: "Remove from plan" });
  await expect(remove).toBeVisible();
  await expect(remove.locator("svg")).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(remove).toHaveCount(0);

  await page.locator("[data-day][aria-label*='gym day, tap to change']").first().click();
  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(page.locator("[data-day][aria-label*='gym day, tap to change']")).toHaveCount(0);
});

test("Live workout: create a missing exercise, collapse its card, finish on one sheet", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Start Workout" }).click();
  await expect(page).toHaveURL(/\/workout/);
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: "+ Add exercise" }).click();
  await page.getByRole("button", { name: "New exercise" }).click();
  await page.getByPlaceholder("e.g. Lever Hip Abduction").fill("Zzz Custom Curl");
  // "curl" auto-fills Biceps.
  await page.getByPlaceholder("e.g. Lever Hip Abduction").press("Enter");
  await expect(page.getByText("Filled in from the name. Tap anything to change it.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Primary muscles/ })).toContainText("Biceps");
  await page.getByRole("button", { name: "Create exercise" }).click();

  const card = page.getByRole("heading", { name: "Zzz Custom Curl" });
  await expect(card).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Add set" })).toBeVisible();

  // Tap the card title: only the picture and name stay.
  await page.getByRole("button", { name: "Collapse Zzz Custom Curl" }).click();
  await expect(page.getByRole("button", { name: "+ Add set" })).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(page.getByLabel("0 of 3 sets done")).toHaveText("0/3");
  await page.getByRole("button", { name: "Expand Zzz Custom Curl" }).click();
  await expect(page.getByRole("button", { name: "+ Add set" })).toBeVisible();

  // Log one set and finish.
  await page.locator("input[inputmode='numeric']").first().fill("10");
  await page.getByRole("button", { name: "Complete set" }).first().click();
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Save workout" }).click();

  // Photos and Save as routine are on one sheet.
  await expect(page.getByRole("button", { name: "Take front photo" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Save as routine" })).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page).toHaveURL(/\/history\//);

  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "My History" })).toBeVisible();
  await expect(page.getByText(/^Week of /)).toHaveCount(0);
});
