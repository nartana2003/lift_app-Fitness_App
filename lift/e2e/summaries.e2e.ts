import { test, expect, type Page } from "@playwright/test";

// The weekly and monthly summaries, opened from the card at the top of Progress. Seven weeks of
// finished workouts are written to IndexedDB. Today is Monday 21 Dec 2026, so the last finished
// week is 14 to 20 Dec.
const NOW = new Date("2026-12-21T12:00:00");
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const SQUAT = "Barbell_Squat";
const PULL = "Wide-Grip_Lat_Pulldown";
const ROW = "Seated_Cable_Rows";
const PRESS = "Standing_Military_Press";
const RDL = "Romanian_Deadlift";
const LEG_PRESS = "Leg_Press";
const LEG_EXT = "Leg_Extensions";

type Lift = [exercise: string, sets: number, reps: number, weight: number];

/** Three workouts a week (Mon, Wed, Sat); week 0 is 2 to 8 Nov and week 6 is 14 to 20 Dec. */
function plan() {
  const out: { at: string; lifts: Lift[]; minutes: number }[] = [];
  for (let k = 0; k < 7; k++) {
    const at = (day: number) => new Date(2026, 10, 2 + 7 * k + day, 18).toISOString();
    const last = k === 6;
    // New in the last three weeks, so too few sessions to be stalled.
    const legs: Lift[] = k < 4 ? [] : [[LEG_PRESS, 3, 10, 140], [LEG_EXT, 3, 12, 45]];
    // The overhead press never moves. Last week: a heavier bench, more pulldown reps, one more squat set, one more row rep.
    out.push({ at: at(0), minutes: 60, lifts: [[BENCH, 4, 8, last ? 62.5 : 60], [PRESS, 3, 10, 40]] });
    out.push({ at: at(2), minutes: 65, lifts: [[PULL, 4, last ? 10 : 8, 55], [ROW, 4, k === 0 ? 12 : last ? 10 : 9, k === 0 ? 50 : 45]] });
    out.push({ at: at(5), minutes: last ? 65 : 55, lifts: [[SQUAT, last ? 5 : 4, 8, 80], [RDL, 3, 10, 60], ...legs] });
  }
  return out;
}

async function seed(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "lift"))).toBe(true);
  await page.evaluate(
    async ({ workouts, press }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("lift");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const tx = db.transaction(["workouts", "workout_exercises", "sets", "routines", "routine_exercises"], "readwrite");
      workouts.forEach(({ at, lifts, minutes }, i) => {
        const w = `e2e-sum-${i}`;
        const end = new Date(Date.parse(at) + minutes * 60_000).toISOString();
        tx.objectStore("workouts").put({ id: w, started_at: at, ended_at: end, notes: null, routine_id: i % 3 ? null : "e2e-sum-push" });
        lifts.forEach(([exercise_id, sets, reps, weight], j) => {
          tx.objectStore("workout_exercises").put({ id: `${w}-${j}`, workout_id: w, exercise_id, position: j });
          for (let n = 1; n <= Number(sets); n++)
            tx.objectStore("sets").put({ id: `${w}-${j}-${n}`, workout_exercise_id: `${w}-${j}`, set_no: n, reps, weight, is_warmup: false, rir: null, completed_at: at });
        });
      });
      for (const [id, name, sets, reps] of [["e2e-sum-push", "Push day", 4, "8-12"], ["e2e-sum-upper", "Upper", 3, "10"]] as const) {
        tx.objectStore("routines").put({ id, name, day_label: null, source: "manual", kind: "routine", source_url: null, platform: null, thumbnail_url: null, creator: null, notes: null, created_at: new Date().toISOString() });
        tx.objectStore("routine_exercises").put({ id: `${id}-e`, routine_id: id, exercise_id: press, position: 0, target_sets: sets, target_reps: reps });
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { workouts: plan(), press: PRESS },
  );
}

const section = (page: Page, title: string) => page.locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

test("weekly summary: from Progress, wins, muscle lists and past weeks", async ({ page }) => {
  await seed(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const card = page.getByRole("link", { name: /Summary/ });
  await expect(card).toContainText("New");
  await expect(card).toContainText("14-20 Dec 2026");
  await expect(card).not.toContainText("records");
  await card.click();

  await expect(page.getByRole("heading", { name: "14-20 Dec 2026" })).toBeVisible();
  await expect(page.getByRole("listitem", { name: /: trained$/ })).toHaveCount(3);
  await expect(section(page, "Wins").getByText("Record:")).toHaveCount(3);
  await expect(page.getByText("You got stronger")).toHaveCount(0);
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(totals).toContainText("3workoutssame");
  await expect(totals).toContainText("3h 10mtime▲ 10m");
  await expect(totals).toContainText("Compared with the week before");
  const wins = section(page, "Wins");
  for (const t of ["+2.5 kg", "+2 reps", "+640 kg total", "+1 rep"]) await expect(wins.getByText(t, { exact: true })).toBeVisible();

  await expect(page.getByRole("heading", { name: "Missed", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Muscles Hit/ })).toHaveCount(0);

  // The groups follow the routines: only the press routine exists, so Shoulders is Primary and the rest are Secondary.
  await expect(section(page, "Primary muscles")).toContainText("Shoulders");
  await expect(section(page, "Secondary muscles").getByText("9,020 kg")).toBeVisible();
  await expect(section(page, "Primary muscles").getByTestId("sets-target").first()).toContainText(/^\d+\/\d+ sets$/);
  await expect(section(page, "Secondary muscles")).toContainText("Triceps");

  // Arrows: back a week, then on to the running week, which is empty and the last one.
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page.getByRole("heading", { name: "7-13 Dec 2026" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Wins" })).toHaveCount(0);
  await page.getByRole("button", { name: "Next week" }).click();
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(page.getByText("No workouts yet this week.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next week" })).toBeDisabled();
  // The address keeps the week, so a reload stays on it.
  await page.getByRole("button", { name: "Previous week" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "14-20 Dec 2026" })).toBeVisible();

  await page.getByRole("button", { name: "Past", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Past summaries" })).toBeVisible();
  await page.getByRole("button", { name: /^2-8 Nov 2026/ }).click();
  await expect(page.getByRole("heading", { name: "2-8 Nov 2026" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous week" })).toBeDisabled();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Past summaries" })).toBeVisible();

  await page.goto("/progress");
  await expect(page.getByRole("link", { name: /Summary/ })).toContainText("14-20 Dec 2026");
  await expect(page.getByText("New", { exact: true })).toHaveCount(0);
});

test("monthly summary: wins, muscle lists and the arrows", async ({ page }) => {
  await seed(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: /Summary/ }).click();
  await page.getByRole("button", { name: "Month", exact: true }).click();
  // December is still running, so the last finished month opens.
  await expect(page.getByRole("heading", { name: "November 2026" })).toBeVisible();
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(page.getByRole("heading", { name: "December 2026" })).toBeVisible();
  await expect(page.getByText("Strong month")).toHaveCount(0);
  await expect(page.getByText("Compared with this point in November")).toBeVisible();
  await expect(section(page, "Wins").getByText("+2.5 kg", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Muscle targets" })).toHaveCount(0);
  await expect(section(page, "Primary muscles").getByTestId("sets-target").first()).toBeVisible();
  await expect(section(page, "Primary muscles").getByText("Target not met").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Next month" })).toBeDisabled();
});

test("the muscle lists filter to targets met and not met, in the week and the month", async ({ page }) => {
  await seed(page);
  for (const query of ["?view=week&date=2026-12-14", "?view=month&date=2026-12-01"]) {
    await page.goto(`/progress/summary${query}`);
    await page.waitForLoadState("networkidle");
    const filter = page.getByRole("group", { name: "Show muscles" });
    await expect(filter.getByRole("button", { name: "All 16" })).toHaveAttribute("aria-pressed", "true");
    const bars = page.getByTestId("sets-target");
    const met = page.locator('[data-testid="sets-target"][data-met="true"]');
    const missed = page.locator('[data-testid="sets-target"][data-met="false"]');
    const [metCount, missedCount] = [await met.count(), await missed.count()];
    expect(metCount + missedCount).toBe(16);

    await filter.getByRole("button", { name: `Not met ${missedCount}` }).click();
    await expect(bars).toHaveCount(missedCount);
    await expect(met).toHaveCount(0);
    await expect(page.getByText("Target not met")).toHaveCount(0);

    await filter.getByRole("button", { name: `Met ${metCount}`, exact: true }).click();
    await expect(bars).toHaveCount(metCount);
    await expect(missed).toHaveCount(0);

    await filter.getByRole("button", { name: "All 16" }).click();
    await expect(bars).toHaveCount(16);
    await expect(page.getByText("Target not met")).toHaveCount(missedCount);
  }
});

// Use on Stalled lifts: e2e/summary-stalled-use.e2e.ts.

// The links a notification opens (lib/push/summaryPush.ts). No push is sent in e2e: Supabase and its keys are blank.
test("the links in the weekly and monthly notifications open the summary they announce", async ({ page }) => {
  await seed(page);
  // Sunday evening: the week that ends today. Tapped on Tuesday, it is still that week.
  for (const now of ["2026-12-20T20:05:00", "2026-12-22T09:00:00"]) {
    await page.clock.setFixedTime(new Date(now));
    await page.goto("/progress/summary?view=week&date=2026-12-19");
    await expect(page.getByRole("heading", { name: "14-20 Dec 2026" })).toBeVisible();
    await expect(section(page, "Wins")).toBeVisible();
  }
  await page.clock.setFixedTime(new Date("2026-12-31T20:05:00"));
  await page.goto("/progress/summary?view=month&date=2026-12-31");
  await expect(page.getByRole("heading", { name: "December 2026" })).toBeVisible();
  await expect(section(page, "Wins")).toBeVisible();
});

test("both screens fit a phone", async ({ page }) => {
  await seed(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const view of ["week", "month"]) {
      await page.goto(`/progress/summary?view=${view}&date=2026-12-14`);
      await expect(page.getByRole("heading", { name: "Primary muscles" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      const wide = await page.evaluate(() => [...document.querySelectorAll("main *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && !e.closest("[aria-hidden]")).length);
      expect(wide).toBe(0);
    }
  }
});
