import { test, expect, type Page } from "@playwright/test";

// New exercise form (approved mockup B, summary card): Name, auto-fill note, one
// box with Type, Primary, Secondary and Equipment rows (closed until tapped),
// Photo, Video link, Create. Auto-fill uses the catalogue, then keyword rules,
// and never overwrites the user's own choice. A custom exercise saved as Cardio
// logs time and distance like built-in cardio: in the workout, after a reload,
// offline, and in history.
const PIXEL_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

type Custom = { id: string; name: string; category: string; muscle_groups: string[]; secondary_groups: string[]; equipment: string };

/** Rows of one IndexedDB store, read without Dexie. */
const all = <T,>(page: Page, store: string) =>
  page.evaluate(
    (s) =>
      new Promise<T[]>((resolve, reject) => {
        const open = indexedDB.open("lift");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const q = open.result.transaction([s]).objectStore(s).getAll();
          q.onsuccess = () => {
            open.result.close();
            resolve(q.result as T[]);
          };
          q.onerror = () => reject(q.error);
        };
      }),
    store,
  );

const nameBox = (page: Page) => page.getByPlaceholder("e.g. Lever Hip Abduction");
const row = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^${label}`) });

test("a custom cardio exercise made in the workout logs time and km, after a reload, offline and in history", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Start Workout" }).click();
  await expect(page).toHaveURL(/\/workout/);
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: "+ Add exercise" }).click();
  await page.getByRole("button", { name: "New exercise" }).click();
  await nameBox(page).fill("E2E Rowing machine");
  await nameBox(page).press("Enter");
  await expect(page.getByText("Filled in from the name. Tap anything to change it.")).toBeVisible();
  await expect(row(page, "Type")).toContainText("Cardio");
  await expect(row(page, "Primary muscles")).toContainText("Back, Quads");
  await page.getByRole("button", { name: "Create exercise" }).click();

  await expect(page.getByRole("heading", { name: "E2E Rowing machine" })).toBeVisible();
  await expect(page.getByText("Km", { exact: true })).toBeVisible();
  await expect(page.getByText("Reps", { exact: true })).toHaveCount(0);
  const custom = (await all<Custom>(page, "custom_exercises")).find((c) => c.name === "E2E Rowing machine")!;
  expect(custom).toMatchObject({ category: "cardio", muscle_groups: ["Back", "Quads"], secondary_groups: ["Hamstrings", "Biceps"], equipment: "Machine/Cable" });
  // Queued for sync with its type, so another device gets it as cardio too.
  const queued = (await all<{ table: string; row: Custom }>(page, "outbox")).filter((o) => o.table === "exercises");
  expect(queued.map((o) => o.row.category)).toEqual(["cardio"]);

  // Still cardio after a reload.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Expand E2E Rowing machine" }).click();
  const time = page.getByLabel("Time, set 1");
  await expect(time).toBeVisible();

  // And offline: time and km log, no rest timer or effort prompt.
  await context.setOffline(true);
  await time.fill("2000");
  await time.blur();
  await expect(time).toHaveValue("20:00");
  await page.getByLabel("Km, set 1").fill("5");
  await page.getByRole("button", { name: "Complete set" }).click();
  await expect(page.getByRole("button", { name: "Undo set" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
  await expect(page.getByText("How many more reps could you have done?")).toHaveCount(0);
  await context.setOffline(false);
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Save workout" }).click();
  await expect(page.getByRole("button", { name: "Finish" })).toHaveCount(0);

  const [workout] = await all<{ id: string }>(page, "workouts");
  await page.goto(`/history/${workout.id}`);
  await page.waitForLoadState("networkidle");
  const card = page.getByRole("region", { name: "E2E Rowing machine" });
  await expect(card.getByText("Time & distance")).toBeVisible();
  await expect(card.getByText("20:00 · 5 km")).toBeVisible();

  // It counts toward the weekly cardio goal on Progress, like built-in cardio.
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const goal = page.locator("section").filter({ has: page.getByRole("heading", { name: "Cardio goal" }) });
  await expect(goal.locator("span").filter({ hasText: /^20 \/ 150 min$/ })).toBeVisible();
  await expect(goal.locator("span").filter({ hasText: /^5 km$/ })).toBeVisible();
});

test("new exercise page: rows open and close, own choices are kept, Use suggestion, primary leaves secondary, photo saved", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/exercises/new");
  await page.waitForLoadState("networkidle");

  // All four rows start closed; a tap opens one and a second tap closes it.
  for (const label of ["Type", "Primary muscles", "Secondary muscles", "Equipment"]) {
    await expect(row(page, label)).toHaveAttribute("aria-expanded", "false");
  }
  await expect(page.getByRole("button", { name: "Create exercise" })).toBeDisabled();
  await expect(page.getByText("Pick at least one primary muscle.")).toBeVisible();

  // A name nobody knows leaves the muscles empty.
  await nameBox(page).fill("E2E Zzq move");
  await nameBox(page).press("Enter");
  await expect(page.getByText("Could not tell from the name. Pick below.")).toBeVisible();
  await expect(row(page, "Primary muscles")).toContainText("Choose");

  // The user's own choice is never overwritten by the next auto-fill.
  await row(page, "Equipment").click();
  await expect(row(page, "Equipment")).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Kettlebell", exact: true }).click();
  await row(page, "Equipment").click();
  await expect(page.getByRole("button", { name: "Kettlebell", exact: true })).toHaveCount(0);
  await nameBox(page).fill("E2E Cable curl");
  await nameBox(page).press("Enter");
  await expect(page.getByText("Edited by you.")).toBeVisible();
  await expect(row(page, "Equipment")).toContainText("Kettlebell");
  await expect(row(page, "Primary muscles")).toContainText("Choose");

  await page.getByRole("button", { name: "Use suggestion" }).click();
  await expect(row(page, "Primary muscles")).toContainText("Biceps");
  await expect(row(page, "Secondary muscles")).toContainText("Forearms");
  await expect(row(page, "Equipment")).toContainText("Machine/Cable");

  // A primary muscle is disabled in secondary and taken out of it.
  await row(page, "Primary muscles").click();
  await page.getByRole("button", { name: "Forearms", exact: true }).click();
  await expect(row(page, "Secondary muscles")).toContainText("None");
  await row(page, "Secondary muscles").click();
  await expect(page.getByRole("button", { name: "Forearms", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Biceps", exact: true })).toBeDisabled();

  await page.getByLabel("Photo file").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: Buffer.from(PIXEL_B64, "base64") });
  await expect(page.getByRole("button", { name: /Photo added/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole("button", { name: "Create exercise" }).click();
  await expect(page).toHaveURL(/\/exercises\/custom-/);
  await page.waitForLoadState("networkidle");
  // The photo is the exercise's own photo, so its page can change or remove it.
  await expect(page.getByRole("img", { name: "E2E Cable curl", exact: true })).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await expect(page.getByRole("button", { name: "Change photo or video" })).toBeVisible();
  const custom = (await all<Custom>(page, "custom_exercises")).find((c) => c.name === "E2E Cable curl")!;
  expect(custom).toMatchObject({ category: "strength", muscle_groups: ["Biceps", "Forearms"], secondary_groups: [], equipment: "Machine/Cable" });
});
