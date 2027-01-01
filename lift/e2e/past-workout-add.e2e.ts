import { test, expect } from "@playwright/test";

// A finished workout, Edit from the three-dots menu: add a missed set and a missed
// exercise, remove a set added by mistake, and leave one exercise blank. All local.
test("adds a missed set and exercise to a past workout and keeps them after a reload", async ({ page }) => {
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
    tx.objectStore("workouts").put({ id: "e2e-pa", started_at: at, ended_at: new Date(start.getTime() + 50 * 60e3).toISOString(), notes: "Push day", routine_id: null });
    tx.objectStore("workout_exercises").put({ id: "e2e-pa-we", workout_id: "e2e-pa", exercise_id: "Barbell_Bench_Press_-_Medium_Grip", position: 0 });
    for (const [n, reps] of [10, 8].entries())
      tx.objectStore("sets").put({ id: `e2e-pa-s${n}`, workout_exercise_id: "e2e-pa-we", set_no: n + 1, reps, weight: 60, is_warmup: false, rir: null, completed_at: at });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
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
  await bench.getByRole("button", { name: "Remove set 4" }).click();
  await expect(bench.getByRole("textbox", { name: "Reps, set 4" })).toHaveCount(0);
  await expect(bench.getByRole("button", { name: "Remove set 1" })).toHaveCount(0);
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
