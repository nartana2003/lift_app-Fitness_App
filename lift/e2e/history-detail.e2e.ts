import { test, expect } from "@playwright/test";

// History detail: no weekday title, date and time of start, then Duration,
// Volume, Sets and Records, a body map with the muscles worked as chips, and each
// exercise as a card with its picture, a SET / WEIGHT & REPS table and one combined
// badge with the gains of the records a set earned. Edit lives in the three-dots
// menu and a Done button in the header ends it. All local.

test("history detail shows the summary, body map, set table and record badge, and edits from the menu", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift")))
    .toBe(true);

  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const start = new Date(Date.now() - 3 * 864e5);
    const before = new Date(Date.now() - 9 * 864e5);
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    // An earlier session of the same exercise, so the later one can beat it.
    tx.objectStore("workouts").put({ id: "e2e-hd-old", started_at: before.toISOString(), ended_at: new Date(before.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-hd-old-we", workout_id: "e2e-hd-old", exercise_id: "3_4_Sit-Up", position: 0 });
    tx.objectStore("sets").put({ id: "e2e-hd-old-s0", workout_exercise_id: "e2e-hd-old-we", set_no: 1, reps: 5, weight: 8, is_warmup: false, rir: 2, completed_at: before.toISOString() });
    tx.objectStore("workouts").put({
      id: "e2e-hd",
      started_at: start.toISOString(),
      ended_at: new Date(start.getTime() + 40 * 60e3).toISOString(),
      notes: null,
      routine_id: null,
    });
    tx.objectStore("workout_exercises").put({ id: "e2e-hd-we", workout_id: "e2e-hd", exercise_id: "3_4_Sit-Up", position: 0 });
    tx.objectStore("sets").put({
      id: "e2e-hd-s0",
      workout_exercise_id: "e2e-hd-we",
      set_no: 1,
      reps: 5,
      weight: 10,
      is_warmup: false,
      rir: 2,
      completed_at: start.toISOString(),
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });

  await page.goto("/history/e2e-hd");
  await expect(page.getByRole("heading", { name: "Workout", exact: true })).toBeVisible();
  const weekday = new Date(Date.now() - 3 * 864e5).toLocaleDateString("en-US", { weekday: "long" });
  await expect(page.getByRole("heading", { name: weekday })).toHaveCount(0);
  await expect(page.getByText("Duration")).toBeVisible();
  await expect(page.getByText("Volume").first()).toBeVisible();
  await expect(page.getByText("Records", { exact: true })).toBeVisible();
  // .first(): the Total sets tile further down also says sets.
  await expect(page.getByText("Sets", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Sets", { exact: true }).first().locator("xpath=following-sibling::p")).toHaveText("1");
  await expect(page.getByRole("img", { name: "3/4 Sit-Up" })).toBeVisible();
  // The options button is three dots stacked vertically.
  const dots = page.getByRole("button", { name: "More options" }).locator("circle");
  await expect(dots).toHaveCount(3);
  const ys = await dots.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y));
  expect(ys[0]).toBeLessThan(ys[1]);
  expect(ys[1]).toBeLessThan(ys[2]);
  // A logged RIR is not shown on the detail page.
  await expect(page.getByText(/RIR/)).toHaveCount(0);
  // Body map next to the stats.
  await expect(page.getByText("Front", { exact: true })).toBeVisible();
  await expect(page.getByText("Back", { exact: true })).toBeVisible();
  // The muscles are not repeated as chips: Muscle split shows them further down.
  await expect(page.getByRole("list", { name: "Muscles worked" })).toHaveCount(0);
  // No comparison with the last session.
  await expect(page.getByText(/last time/i)).toHaveCount(0);

  // Safari does not derive the map width from the CSS aspect-ratio: with it ignored the
  // stats column must still keep its width and the page must not scroll sideways.
  await page.addStyleTag({ content: "*{aspect-ratio:auto !important}" });
  const stats = page.getByTestId("detail-stats");
  expect((await stats.boundingBox())!.width).toBeGreaterThanOrEqual(120);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The exercise is a card: name, set count, and a SET / WEIGHT & REPS / 1RM table.
  await expect(page.getByRole("heading", { name: "Exercises" })).toBeVisible();
  const card = page.getByRole("region", { name: "3/4 Sit-Up" });
  await expect(card.getByText("1 set", { exact: true })).toBeVisible();
  for (const h of ["Set", "Weight & reps"]) await expect(card.getByText(h, { exact: true })).toBeVisible();
  await expect(card.getByText("10kg × 5")).toBeVisible();
  // No est. 1RM anywhere: no column, no value, no badge.
  await expect(page.getByText(/1RM/)).toHaveCount(0);
  await expect(card.getByText("11.7")).toHaveCount(0);

  // 10 kg beats the earlier 8 kg: one badge with both gains, weight and session volume.
  await expect(card.getByText("+2kg · +10kg vol")).toBeVisible();
  // The Records total counts only the records shown: weight and volume.
  await expect(page.getByText("Records", { exact: true }).locator("xpath=following-sibling::p")).toHaveText("2");

  // No plain Edit link: Edit is in the three-dots menu with Save as routine.
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await page.getByRole("button", { name: "More options" }).click();
  await expect(page.getByRole("menuitem", { name: "Save as routine" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(page.getByRole("menuitem", { name: "Save as routine" })).toHaveCount(0);
  // Editing swaps the set row for weight and reps inputs; Done is a 44px primary button in the header.
  await expect(card.getByRole("textbox")).toHaveCount(2);
  const done = page.locator("header").getByRole("button", { name: "Done" });
  await expect(done).toBeVisible();
  expect((await done.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await card.getByRole("textbox").nth(1).fill("7");
  await done.click();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await expect(done).toHaveCount(0);
  await expect(card.getByText("10kg × 7")).toBeVisible();
  // The edit is stored: it is still there after a reload.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "3/4 Sit-Up" }).getByText("10kg × 7")).toBeVisible();
});

// Muscle split and Muscle overview: after the exercises, the last section of the page.
// Bench press (chest; shoulders and triceps secondary), barbell curl (biceps;
// forearms secondary) and bodyweight crunches. All local.
test("muscle charts: select a point, switch to volume, collapse secondary muscles", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift")))
    .toBe(true);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const start = new Date(Date.now() - 2 * 864e5);
    const at = start.toISOString();
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    tx.objectStore("workouts").put({ id: "e2e-mc", started_at: at, ended_at: new Date(start.getTime() + 50 * 60e3).toISOString(), notes: null, routine_id: null });
    const ex: [string, number, number][] = [
      ["Barbell_Bench_Press_-_Medium_Grip", 60, 8],
      ["Barbell_Curl", 20, 10],
      ["Crunches", 0, 15],
    ];
    ex.forEach(([id, weight, reps], i) => {
      tx.objectStore("workout_exercises").put({ id: `e2e-mc-we${i}`, workout_id: "e2e-mc", exercise_id: id, position: i });
      for (let n = 0; n < 3; n++)
        tx.objectStore("sets").put({ id: `e2e-mc-s${i}-${n}`, workout_exercise_id: `e2e-mc-we${i}`, set_no: n + 1, reps, weight, is_warmup: false, rir: null, completed_at: at });
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.goto("/history/e2e-mc");
  await page.waitForLoadState("networkidle");

  // Order: Exercises, Muscle split, Muscle overview. The bottom Delete button moved into the menu.
  await expect(page.getByRole("button", { name: "Delete workout" })).toHaveCount(0);
  const ys = await Promise.all(
    [
      page.getByRole("heading", { name: "Exercises" }),
      page.getByRole("heading", { name: "Muscle split" }),
      page.getByRole("heading", { name: "Muscle overview" }),
    ].map(async (l) => (await l.boundingBox())!.y),
  );
  expect([...ys].sort((a, b) => a - b)).toEqual(ys);

  // Primary muscles by volume: chest 1440 kg, biceps 600 kg, abs bodyweight.
  const primary = page.getByRole("list", { name: "Primary muscles" });
  await expect(primary.getByRole("listitem")).toHaveCount(3);
  await expect(primary.getByRole("listitem").nth(0)).toContainText("Chest");
  await expect(primary.getByRole("listitem").nth(0)).toContainText("1,440kg");
  await expect(primary.getByRole("listitem").nth(2)).toContainText("Bodyweight");
  const secondary = page.getByRole("list", { name: "Secondary muscles" });
  await expect(secondary.getByRole("listitem")).toHaveCount(3);
  await expect(secondary.getByText("1.5 sets").first()).toBeVisible();
  // One black bar per row, none for the bodyweight muscle, and no sets bar or Sets legend.
  await expect(primary.getByRole("listitem").nth(0).locator("[data-bar]")).toHaveCount(1);
  await expect(primary.getByRole("listitem").nth(2).locator("[data-bar]")).toHaveCount(0);
  await expect(primary.getByRole("listitem").nth(2)).toContainText("Bodyweight");
  await expect(page.locator("[data-bar]").first()).toHaveCSS("height", "8px");
  // The longest bar is the same width in every row's column; Bodyweight cannot shrink it.
  const cols = await primary.getByRole("listitem").evaluateAll((els) => els.map((e) => e.children[1].getBoundingClientRect().width));
  expect(Math.max(...cols) - Math.min(...cols)).toBeLessThan(1);
  await expect(page.getByText("Tap a point to see that muscle.")).toHaveCount(0);
  await expect(page.getByText("Primary", { exact: true })).toHaveCount(0);

  // Select a point: details show, the bar row is highlighted; again clears it.
  const chest = page.getByRole("button", { name: "Chest: 3 sets" });
  const hit = (await chest.boundingBox())!;
  expect(hit.width).toBeGreaterThanOrEqual(43);
  await chest.click();
  await expect(chest).toHaveAttribute("aria-pressed", "true");
  const detail = page.getByRole("heading", { level: 3, name: /Chest/ }).locator("..");
  await expect(detail).toContainText("Primary");
  await expect(detail).toContainText("Barbell Bench Press - Medium Grip");
  // Selected: bigger black point with an outer ring.
  await expect(chest.locator("[data-ring]")).toHaveCount(1);
  await expect(primary.getByRole("listitem").nth(0)).toHaveAttribute("data-selected", "true");
  await chest.click();
  await expect(chest).toHaveAttribute("aria-pressed", "false");
  await expect(chest.locator("[data-ring]")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 3, name: /Chest/ })).toHaveCount(0);
  await expect(page.getByText("Tap a point to see that muscle.")).toHaveCount(0);

  // Keyboard: focus a point and press Enter.
  await page.getByRole("button", { name: "Forearms: 1.5 sets" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 3, name: /Forearms/ }).locator("..")).toContainText("Secondary");

  // Switch to volume: the points now read kg, bodyweight muscles say Bodyweight.
  await page.getByRole("button", { name: /Total volume/ }).click();
  await expect(page.getByRole("button", { name: /Total volume/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Chest: 1,440kg" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Abs/Core: Bodyweight" })).toBeVisible();

  // Collapse the secondary muscles.
  await page.getByRole("button", { name: "Secondary muscles" }).click();
  await expect(secondary).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Secondary muscles" })).toHaveAttribute("aria-expanded", "false");

  // The info button shows a short help line.
  await page.getByRole("button", { name: "About this chart" }).click();
  await expect(page.getByText(/Each point is how much work/)).toBeVisible();

  // No horizontal page scroll at 390px.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

// The three-dots menu is a floating popover: it overlays the page, closes on Escape
// and on an outside tap, and Delete workout lives in it (with the confirmation).
test("options menu floats over the page, closes, and deletes the workout", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift")))
    .toBe(true);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const start = new Date(Date.now() - 864e5);
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    tx.objectStore("workouts").put({ id: "e2e-menu", started_at: start.toISOString(), ended_at: new Date(start.getTime() + 40 * 60e3).toISOString(), notes: "Menu day", routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-menu-we", workout_id: "e2e-menu", exercise_id: "3_4_Sit-Up", position: 0 });
    tx.objectStore("sets").put({ id: "e2e-menu-s0", workout_exercise_id: "e2e-menu-we", set_no: 1, reps: 5, weight: 10, is_warmup: false, rir: null, completed_at: start.toISOString() });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.goto("/history/e2e-menu");
  await page.waitForLoadState("networkidle");

  const dots = page.getByRole("button", { name: "More options" });
  const exercises = page.getByRole("heading", { name: "Exercises" });
  const yBefore = (await exercises.boundingBox())!.y;
  await dots.click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Edit", "Save as routine", "Delete workout"]);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  // Overlay: nothing moved, the menu is 208px wide (w-52), right edge on the button, inside the screen.
  expect((await exercises.boundingBox())!.y).toBe(yBefore);
  const m = (await menu.boundingBox())!;
  expect(Math.round(m.width)).toBe(208);
  expect(m.x).toBeGreaterThanOrEqual(0);
  expect(m.x + m.width).toBeLessThanOrEqual(390);
  expect((await menu.getByRole("menuitem").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // Keyboard: the button controls the menu, arrows move between items and wrap, Tab out closes it.
  const menuId = await dots.getAttribute("aria-controls");
  expect(menuId).toBeTruthy();
  expect(await menu.getAttribute("id")).toBe(menuId);
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Save as routine" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Delete workout" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Edit" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dots).toBeFocused();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(menu.getByRole("menuitem", { name: "Delete workout" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu).toHaveCount(0);
  await expect(dots).toHaveAttribute("aria-expanded", "false");
  await dots.click();
  await expect(menu).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(dots).toBeFocused();
  await dots.click();
  await exercises.click();
  await expect(menu).toHaveCount(0);

  // Declining the confirmation keeps the workout; accepting deletes it and goes home.
  await dots.click();
  await page.getByRole("menuitem", { name: "Delete workout" }).click();
  const card = page.getByRole("alertdialog", { name: "Delete this workout?" });
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card).toHaveCount(0);
  await expect(page).toHaveURL(/\/history\/e2e-menu$/);
  await expect(page.getByRole("heading", { name: "Menu day" })).toBeVisible();
  await dots.click();
  await page.getByRole("menuitem", { name: "Delete workout" }).click();
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Menu day")).toHaveCount(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
