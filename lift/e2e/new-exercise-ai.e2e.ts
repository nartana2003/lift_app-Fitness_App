import { test, expect, type Page } from "@playwright/test";

// New exercise form, AI auto-fill: for a name the catalogue does not know, the
// form asks POST /api/ai/classify-exercise (stubbed here: the e2e build has no
// key) and fills type, muscles and equipment from the answer. When the route
// fails or the device is offline, the keyword rules fill in instead, quietly.
// The user's own choices always win. Only the name is sent.
const ROUTE = "**/api/ai/classify-exercise";
const SLED = { type: "Strength", primary: ["Quads", "Glutes"], secondary: ["Calves"], equipment: "Other" };

const nameBox = (page: Page) => page.getByPlaceholder("e.g. Lever Hip Abduction");
const row = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^${label}`) });

async function open(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/exercises/new");
  await page.waitForLoadState("networkidle");
}

async function enterName(page: Page, name: string) {
  await nameBox(page).fill(name);
  await nameBox(page).press("Enter");
}

test("fills from the AI answer and saves it, sending only the name", async ({ page }) => {
  const bodies: unknown[] = [];
  await page.route(ROUTE, (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ json: SLED });
  });
  await open(page);
  await enterName(page, "E2E Sled push");
  await expect(page.getByText("Filled in from the name. Tap anything to change it.")).toBeVisible();
  await expect(row(page, "Type")).toContainText("Strength");
  await expect(row(page, "Primary muscles")).toContainText("Quads, Glutes");
  await expect(row(page, "Secondary muscles")).toContainText("Calves");
  await expect(row(page, "Equipment")).toContainText("Other");
  expect(bodies).toEqual([{ name: "E2E Sled push" }]);

  // A catalogue name is never sent.
  await enterName(page, "Barbell Hip Thrust");
  await expect(row(page, "Primary muscles")).toContainText("Glutes");
  expect(bodies).toHaveLength(1);

  await enterName(page, "E2E Sled push");
  await expect(row(page, "Primary muscles")).toContainText("Quads, Glutes");
  expect(bodies).toHaveLength(1); // asked once per name
  await page.getByRole("button", { name: "Create exercise" }).click();
  await expect(page).toHaveURL(/\/exercises\/custom-/);
});

test("falls back to the keyword rules when the AI route fails, with no error shown", async ({ page }) => {
  await page.route(ROUTE, (route) => route.fulfill({ status: 502, json: { error: "error" } }));
  await open(page);
  await enterName(page, "E2E Cable curl");
  await expect(page.getByText("Filled in from the name. Tap anything to change it.")).toBeVisible();
  await expect(row(page, "Primary muscles")).toContainText("Biceps");
  await expect(row(page, "Equipment")).toContainText("Machine/Cable");
  // Next adds an empty route-announcer alert; only one with text is an error.
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create exercise" })).toBeEnabled();
});

test("offline: no AI request, the keyword rules fill in", async ({ page, context }) => {
  let asked = 0;
  await page.route(ROUTE, (route) => {
    asked++;
    return route.fulfill({ json: SLED });
  });
  await open(page);
  await context.setOffline(true);
  await enterName(page, "E2E Rowing machine");
  await expect(row(page, "Type")).toContainText("Cardio");
  await expect(row(page, "Primary muscles")).toContainText("Back, Quads");
  expect(asked).toBe(0);
  await context.setOffline(false);
});

test("manual changes win over the AI, before and while it answers", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(ROUTE, async (route) => {
    await held;
    await route.fulfill({ json: SLED });
  });
  await open(page);

  // A choice made while the AI is still answering is kept.
  await enterName(page, "E2E Sled push");
  await expect(page.getByText("Checking the name…")).toBeVisible();
  await row(page, "Primary muscles").click();
  await page.getByRole("button", { name: "Chest", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create exercise" })).toBeEnabled();
  release();
  await expect(page.getByText("Edited by you.")).toBeVisible();
  await expect(row(page, "Primary muscles")).toContainText("Chest");
  await expect(row(page, "Primary muscles")).not.toContainText("Quads");

  // Use suggestion applies the AI answer on request.
  await page.getByRole("button", { name: "Use suggestion" }).click();
  await expect(row(page, "Primary muscles")).toContainText("Quads, Glutes");
  await expect(row(page, "Equipment")).toContainText("Other");
});

test("when the AI says Cardio for a strength name, the keyword rules decide", async ({ page }) => {
  await page.route(ROUTE, (route) => route.fulfill({ json: { type: "Cardio", primary: ["Chest"], secondary: [], equipment: "Barbell" } }));
  await open(page);
  await enterName(page, "E2E Incline bench press");
  await expect(page.getByText("Filled in from the name. Tap anything to change it.")).toBeVisible();
  await expect(row(page, "Type")).toContainText("Strength");
  await expect(row(page, "Secondary muscles")).toContainText("Shoulders, Triceps");
});
