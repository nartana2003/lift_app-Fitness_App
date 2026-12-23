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

/** Sets x reps of the press in each routine, as stored. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open("lift");
      r.onsuccess = () => resolve(r.result);
    });
    const rows = await new Promise<{ routine_id: string; target_sets: number; target_reps: string }[]>((resolve) => {
      const q = db.transaction("routine_exercises").objectStore("routine_exercises").getAll();
      q.onsuccess = () => resolve(q.result);
    });
    db.close();
    return rows.map((r) => `${r.routine_id} ${r.target_sets} x ${r.target_reps}`).sort();
  });

test("weekly summary: from Progress, wins, missed, Muscles Hit and past weeks", async ({ page }) => {
  await seed(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  const card = page.getByRole("link", { name: /Weekly summary/ });
  await expect(card).toContainText("New");
  await expect(card).toContainText("14-20 Dec 2026");
  await expect(card).not.toContainText("records");
  await card.click();

  await expect(page.getByRole("heading", { name: "14-20 Dec 2026" })).toBeVisible();
  await expect(page.getByRole("listitem", { name: /: trained$/ })).toHaveCount(3);
  await expect(section(page, "Wins").getByText("Record:")).toHaveCount(3);
  await expect(page.getByText("You got stronger")).toHaveCount(0);
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(totals).toContainText("workouts same");
  await expect(totals).toContainText("time ▲ 10m");
  const wins = section(page, "Wins");
  for (const t of ["+2.5 kg", "+2 reps", "+640 kg total", "+1 rep"]) await expect(wins.getByText(t, { exact: true })).toBeVisible();

  const missed = section(page, "Missed");
  await expect(missed.getByTestId("target-row")).toHaveCount(3);
  await expect(missed.getByText(/^(1st week|\d weeks in a row)$/)).toHaveCount(3);
  await missed.getByRole("button", { name: /^Show \d+ more$/ }).click();
  await expect(missed.getByTestId("target-row").filter({ hasText: "Chest" })).toContainText("4 of 11");
  const short = await missed.getByTestId("target-row").count();
  expect(short).toBeGreaterThan(3);
  await missed.getByRole("button", { name: /Muscles Hit/ }).click();
  await expect(missed.getByTestId("target-row").filter({ hasText: "Quads" })).toContainText("11 of 11");
  expect(await missed.getByTestId("target-row").count()).toBeGreaterThan(short);
  await missed.getByRole("button", { name: /Muscles Hit/ }).click();
  await expect(missed.getByTestId("target-row")).toHaveCount(short);

  await expect(section(page, "Primary muscles")).toContainText("9,020 kg");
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
  await expect(page.getByRole("link", { name: /Weekly summary/ })).toContainText("14-20 Dec 2026");
  await expect(page.getByText("New", { exact: true })).toHaveCount(0);
});

test("monthly summary: biggest wins, muscle targets and the arrows", async ({ page }) => {
  await seed(page);
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: /Monthly summary/ }).click();
  // December is still running, so the last finished month opens.
  await expect(page.getByRole("heading", { name: "November 2026" })).toBeVisible();
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(page.getByRole("heading", { name: "December 2026" })).toBeVisible();
  await expect(page.getByText("Strong month")).toHaveCount(0);
  await expect(page.getByText("Compared with this point in November")).toBeVisible();
  await expect(section(page, "Biggest wins").getByText("+2.5 kg", { exact: true })).toBeVisible();
  const targets = section(page, "Muscle targets");
  await expect(targets.getByTestId("target-row")).toHaveCount(4);
  await expect(targets.getByText(/^Hit \d of 3 weeks$/)).toHaveCount(4);
  await targets.getByRole("button", { name: "Show 12 more" }).click();
  await expect(targets.getByTestId("target-row")).toHaveCount(16);
  await expect(page.getByRole("button", { name: "Next month" })).toBeDisabled();
});

test("Use in routine changes every routine with the lift, and Undo puts them back", async ({ page }) => {
  await seed(page);
  await page.goto("/progress/summary");
  await page.waitForLoadState("networkidle");
  const before = ["e2e-sum-push 4 x 8-12", "e2e-sum-upper 3 x 10"];
  const card = section(page, "Stalled lifts");
  await expect(card.getByText("40 kg x 10, flat for 4 weeks")).toBeVisible();
  await expect(card.getByText("4 x 5-8 at 42.5 kg")).toBeVisible();
  // Not in a routine: the sets done last time.
  await expect(card.getByText("5 x 5-8 at 85 kg")).toBeVisible();
  expect(await stored(page)).toEqual(before);

  await card.getByRole("button", { name: "Use in routine" }).click();
  await expect(card.getByText("Routines updated")).toBeVisible();
  await expect(card.getByText(/Push day now has 4 sets of 5-8/)).toBeVisible();
  expect(await stored(page)).toEqual(["e2e-sum-push 4 x 5-8", "e2e-sum-upper 3 x 5-8"]);

  // Undo is still there after leaving the screen and after a reload.
  await page.goto("/progress");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: /Weekly summary/ }).click();
  await expect(card.getByText("Routines updated")).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(card.getByText(/Push day now has 4 sets of 5-8/)).toBeVisible();
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(card.getByRole("button", { name: "Use in routine" })).toBeVisible();
  expect(await stored(page)).toEqual(before);

  // Used again, the workout started from the routine suggests the promised weight.
  await card.getByRole("button", { name: "Use in routine" }).click();
  await expect(card.getByText(/Your next workout suggests 42\.5 kg\./)).toBeVisible();
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Start Workout" }).click();
  const list = page.getByRole("group", { name: "Start from" });
  await list.getByRole("combobox").click();
  await page.getByRole("option", { name: /Push day/ }).click();
  await list.getByRole("button", { name: "Start routine" }).click();
  await page.waitForURL("**/workout");
  await page.getByRole("button", { name: /^Expand / }).click();
  await expect(page.getByRole("button", { name: /^Use suggestion: .*@ 42\.5kg/ })).toBeVisible();
});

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
  await expect(section(page, "Biggest wins")).toBeVisible();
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
