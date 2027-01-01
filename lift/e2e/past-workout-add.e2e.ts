import { test, expect, type Page } from "@playwright/test";

// A finished workout, Edit from the three-dots menu: add a missed set and a missed
// exercise, remove a set added by mistake and one saved earlier, and leave one exercise blank. All local.
async function seed(page: Page) {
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
    const day = 864e5;
    const start = new Date(Date.now() - 2 * day);
    const at = start.toISOString();
    const tx = db.transaction(["workouts", "workout_exercises", "sets"], "readwrite");
    tx.objectStore("workouts").put({ id: "e2e-pa", started_at: at, ended_at: new Date(start.getTime() + 50 * 60e3).toISOString(), notes: "Push day", routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-pa-we", workout_id: "e2e-pa", exercise_id: "Barbell_Bench_Press_-_Medium_Grip", position: 0 });
    // A lighter workout before it, so its first set has a record badge.
    const before = new Date(start.getTime() - 7 * day).toISOString();
    tx.objectStore("workouts").put({ id: "e2e-pb", started_at: before, ended_at: before, notes: null, routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-pb-we", workout_id: "e2e-pb", exercise_id: "Barbell_Bench_Press_-_Medium_Grip", position: 0 });
    tx.objectStore("sets").put({ id: "e2e-pb-s", workout_exercise_id: "e2e-pb-we", set_no: 1, reps: 5, weight: 40, is_warmup: false, rir: null, completed_at: before });
    for (const [n, reps] of [10, 8].entries())
      tx.objectStore("sets").put({ id: `e2e-pa-s${n}`, workout_exercise_id: "e2e-pa-we", set_no: n + 1, reps, weight: 60, is_warmup: false, rir: null, completed_at: at });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

test("adds a missed set and exercise to a past workout and keeps them after a reload", async ({ page }) => {
  await seed(page);
  await page.goto("/history/e2e-pa");
  await page.waitForLoadState("networkidle");

  const bench = page.getByRole("region", { name: "Barbell Bench Press - Medium Grip" });
  const curl = page.getByRole("region", { name: "Barbell Curl", exact: true });
  const edit = async () => {
    await page.getByRole("button", { name: "More options" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
  };
  const pick = async (name: string) => {
    await page.getByRole("button", { name: "+ Add exercises" }).click();
    await page.getByPlaceholder(/search/i).fill(name);
    await page.getByRole("button", { name: new RegExp(`^(Select )?${name}`) }).first().click();
    await page.getByRole("button", { name: "Add 1 exercise" }).click();
  };

  // Nothing to add with until Edit is open.
  await expect(page.getByRole("button", { name: /Add set|Add exercises/ })).toHaveCount(0);
  await edit();

  // Two sets added with the last set's numbers; one is a mistake and goes again.
  const addSet = bench.getByRole("button", { name: /^Add set/ });
  await addSet.click();
  await expect(bench.getByRole("textbox", { name: "Reps, set 3" })).toHaveValue("8");
  await addSet.click();
  await bench.getByRole("button", { name: /^Remove set 4 of/ }).click();
  await expect(bench.getByRole("textbox", { name: "Reps, set 4" })).toHaveCount(0);
  await bench.getByRole("textbox", { name: "Reps, set 3" }).fill("6");

  // A missed exercise, filled in, and one left blank.
  await pick("Barbell Curl");
  await expect(curl).toBeVisible();
  await curl.getByRole("textbox").first().fill("25");
  await curl.getByRole("textbox", { name: "Reps, set 1" }).fill("12");
  await pick("Crunches");
  await expect(page.getByRole("region", { name: "Crunches", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: "Done" }).click();
  for (let i = 0; i < 2; i++) {
    await expect(bench.getByText("60kg × 6")).toBeVisible();
    await expect(curl.getByText("25kg × 12")).toBeVisible();
    await expect(page.getByRole("region", { name: "Crunches", exact: true })).toHaveCount(0);
    // 3 bench sets and 1 curl.
    await expect(page.getByTestId("detail-stats").getByText("Sets", { exact: true }).locator("xpath=following-sibling::p")).toHaveText("4");
    if (i === 0) {
      await page.reload();
      await page.waitForLoadState("networkidle");
    }
  }
});

test("removes a set saved earlier after asking, and keeps it gone after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await seed(page);
  // A cardio exercise with one set: the widest row.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(["workout_exercises", "sets"], "readwrite");
    tx.objectStore("workout_exercises").put({ id: "e2e-pa-run", workout_id: "e2e-pa", exercise_id: "Running_Treadmill", position: 1 });
    tx.objectStore("sets").put({ id: "e2e-pa-run-s", workout_exercise_id: "e2e-pa-run", set_no: 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: new Date().toISOString(), duration_sec: 1200, distance_km: 3.5 });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.goto("/history/e2e-pa");
  await page.waitForLoadState("networkidle");

  const bench = page.getByRole("region", { name: "Barbell Bench Press - Medium Grip" });
  const run = page.getByRole("region", { name: "Running, Treadmill" });
  const dialog = page.getByRole("alertdialog", { name: "Remove this set?" });
  const removeButtons = page.getByRole("button", { name: /^Remove set/ });
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();

  // Every set has its X on the line of its inputs, in one column, also with a badge and on cardio.
  await expect(removeButtons).toHaveCount(3);
  await expect(bench.getByText(/Records:/).first()).toBeVisible();
  const columns = new Set<number>();
  for (const [x, input] of [
    [bench.getByRole("button", { name: /^Remove set 1 of/ }), bench.getByRole("textbox", { name: "Reps, set 1" })],
    [bench.getByRole("button", { name: /^Remove set 2 of/ }), bench.getByRole("textbox", { name: "Reps, set 2" })],
    [run.getByRole("button", { name: /^Remove set 1 of/ }), run.getByRole("textbox", { name: "Time, set 1" })],
  ]) {
    const a = (await x.boundingBox())!;
    const b = (await input.boundingBox())!;
    expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThanOrEqual(2);
    columns.add(Math.round(a.x));
  }
  expect(columns.size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // Cancel keeps the set, Remove takes it out.
  await bench.getByRole("button", { name: /^Remove set 2 of/ }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(removeButtons).toHaveCount(3);
  await bench.getByRole("button", { name: /^Remove set 2 of/ }).click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(bench.getByRole("textbox", { name: "Reps, set 2" })).toHaveCount(0);

  // The only set of an exercise takes the exercise with it; then the last set left has no X.
  await run.getByRole("button", { name: /^Remove set 1 of/ }).click();
  await expect(dialog).toContainText("the exercise is removed too");
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(run).toHaveCount(0);
  await expect(removeButtons).toHaveCount(0);

  await page.getByRole("button", { name: "Done" }).click();
  for (let i = 0; i < 2; i++) {
    await expect(bench.getByText("60kg × 10")).toBeVisible();
    await expect(bench.getByText("60kg × 8")).toHaveCount(0);
    await expect(run).toHaveCount(0);
    if (i === 0) {
      await page.reload();
      await page.waitForLoadState("networkidle");
    }
  }
});
