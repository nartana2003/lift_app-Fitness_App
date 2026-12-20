// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type CatchUpWeekData, type PlannedDayRow } from "../offline/db";
import { LEGACY_RENAME_TIME } from "../offline/remote";
import { CATCH_UP_ADDED_KEY, type CatchUpAddition } from "../catchUp";
import {
  addedMuscles,
  addedStands,
  clearPlanStash,
  copyExercises,
  emptyWeek,
  LEGACY_SWAPS_KEY,
  livePlan,
  markDone,
  mergeExtra,
  moveLegacyCatchUp,
  reconcilePlan,
  rebuildCopiesOf,
  recordAdded,
  routineSig,
  savePlan,
  saveSwap,
  stashPlan,
  tidyCatchUp,
  tidyCopies,
  weekOf,
} from "../catchUpWeek";
import { createRoutine, getRoutine, updateRoutine } from "../routines";
import { clearDay, getDay, planDay } from "../planner";
import { saveSettings } from "../settings";
import { startWorkout } from "../workout";

// The week's Catch up plan (catch_up_weeks): saved once, swaps and adds kept
// with it, the old browser-only data moved in, and "+ catch up" copies rebuilt
// when their routine is edited and tidied away once the week is over.

const NOW = new Date(2026, 9, 14, 12, 0, 0); // Wed 14 Oct 2026, week from Mon 12th
const MON = "2026-10-12";
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const NEXT_WED = new Date(2026, 9, 21, 12, 0, 0);

const item = (exercise_id: string, date: string, sets = 3): CatchUpAddition => ({ exercise_id, muscle: "Chest", date, sets, reason: "Brings Chest to target", in_routine: false, also: [] });
const day = (date: string, status: PlannedDayRow["status"] = "planned", routine_id: string | null = null): PlannedDayRow => ({
  id: `d-${date}`, date, routine_id, status, workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString(),
});
const row = (week = MON) => db.catch_up_weeks.get(week);
const queued = async () => (await db.outbox.toArray()).filter((i) => i.table === "catch_up_weeks").map((i) => i.row.week);

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterEach(() => vi.useRealTimers());

describe("saving the week", () => {
  it("saves the suggestions once; later calls keep the first ones", async () => {
    await savePlan(MON, { trainingDays: [WED, FRI], additions: [{ ...item("bench", WED), orig: "x", parts: [] } as CatchUpAddition] });
    await savePlan(MON, { trainingDays: [THU], additions: [item("row", THU)] });
    const saved = (await row())!;
    // Only the suggestion's own fields are stored.
    expect(saved.data.plan).toEqual({ trainingDays: [WED, FRI], additions: [item("bench", WED)], unmet: [] });
    expect(await queued()).toEqual([MON]);
  });

  it("a fresh plan replaces a used-up one with its swaps and marks, keeping what was added per day and that day's marks", async () => {
    await savePlan(MON, { trainingDays: [WED], additions: [item("bench", WED)] });
    await saveSwap(MON, WED, "bench", "fly");
    // Wednesday has an added record, so its mark stays; Thursday has none, so its mark goes.
    await markDone(MON, [`${WED}|fly|bench`, `${THU}|row`]);
    await recordAdded(WED, (await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [] })), [{ exercise_id: "fly", target_sets: 3, target_reps: "8" }], null);
    await savePlan(MON, { trainingDays: [FRI], additions: [item("row", FRI)], unmet: [{ muscle: "Back", sets: 2 }] }, true);
    const d = (await row())!.data;
    expect(d.plan).toEqual({ trainingDays: [FRI], additions: [item("row", FRI)], unmet: [{ muscle: "Back", sets: 2 }] });
    expect(d.swaps).toEqual({});
    expect(d.done).toEqual([`${WED}|fly|bench`]);
    expect(d.added[WED].sets).toBe(3);
  });

  it("never writes a week bigger than the size cap", async () => {
    await markDone(MON, ["a"]);
    const before = await row();
    await markDone(MON, Array.from({ length: 150 }, (_, i) => `${"k".repeat(300)}${i}`));
    expect(await row()).toEqual(before);
    expect(await queued()).toEqual([MON]);
  });

  it("keeps swaps: a pick, a new pick for the same one, and picking the original back", async () => {
    await saveSwap(MON, FRI, "curl", "hammer");
    expect((await row())!.data.swaps).toEqual({ [`${FRI}|curl`]: "hammer" });
    await saveSwap(MON, FRI, "curl", "preacher");
    expect((await row())!.data.swaps).toEqual({ [`${FRI}|curl`]: "preacher" });
    await saveSwap(MON, FRI, "curl", "curl");
    expect((await row())!.data.swaps).toEqual({});
    // Nothing changes, nothing is written.
    const before = (await row())!.updated_at;
    await saveSwap(MON, FRI, "curl", "curl");
    expect((await row())!.updated_at).toBe(before);
  });

  it("a picked swap saves the plan it was picked from; looking and backing out saves nothing", async () => {
    stashPlan(MON, { trainingDays: [FRI], additions: [item("curl", FRI)] }, false);
    clearPlanStash();
    await saveSwap(MON, FRI, "curl", "curl");
    expect(await row()).toBeUndefined();
    stashPlan(MON, { trainingDays: [FRI], additions: [item("curl", FRI)] }, false);
    await saveSwap(MON, FRI, "curl", "hammer");
    const d = (await row())!.data;
    expect(d.plan?.additions.map((a) => a.exercise_id)).toEqual(["curl"]);
    expect(d.swaps).toEqual({ [`${FRI}|curl`]: "hammer" });
    // The stash is used once, and only for its own week.
    expect(sessionStorage.length).toBe(0);
    stashPlan("2026-10-19", { trainingDays: ["2026-10-20"], additions: [item("curl", "2026-10-20")] }, true);
    await saveSwap(MON, FRI, "curl", "preacher");
    expect((await row())!.data.plan?.additions.map((a) => a.exercise_id)).toEqual(["curl"]);
  });

  it("a week of its own for each week; a key that is not a day is never stored", async () => {
    await saveSwap(MON, FRI, "curl", "hammer");
    expect(await row("2026-10-19")).toBeUndefined();
    await saveSwap("../x", FRI, "curl", "hammer");
    expect(await db.catch_up_weeks.count()).toBe(1);
  });

  it("remembers added parts once each", async () => {
    await markDone(MON, ["a", "b"]);
    await markDone(MON, ["b", "c"]);
    expect((await row())!.data.done).toEqual(["a", "b", "c"]);
  });

  it("each change is later than the one before, even with the clock behind", async () => {
    await markDone(MON, ["a"]);
    const first = (await row())!.updated_at;
    vi.setSystemTime(new Date(NOW.getTime() - 60_000));
    await markDone(MON, ["b"]);
    expect(Date.parse((await row())!.updated_at)).toBeGreaterThan(Date.parse(first));
  });

  it("weekOf follows the week start setting", () => {
    expect(weekOf(FRI, 1)).toBe(MON);
    expect(weekOf(FRI, 0)).toBe("2026-10-11");
  });
});

describe("livePlan", () => {
  const data: CatchUpWeekData = { ...emptyWeek(), plan: { trainingDays: [MON, WED, THU, FRI], additions: [item("a", MON), item("b", WED), item("c", THU), item("d", FRI)] } };

  it("drops days before today and days trained, done, skipped or moved", () => {
    const out = livePlan(data, WED, [day(THU, "skipped")], new Map([[FRI, ["bench"]]]));
    expect(out).toEqual({ trainingDays: [WED], additions: [item("b", WED)] });
    expect(livePlan(data, WED, [day(WED, "done"), day(THU, "moved")], new Map())!.trainingDays).toEqual([FRI]);
  });

  it("drops a day that is no longer a gym day: not planned and not picked by the plan now", () => {
    const out = livePlan(data, WED, [day(THU, "planned")], new Map(), [WED, FRI]);
    expect(out!.trainingDays).toEqual([WED, THU, FRI]);
    expect(livePlan(data, WED, [], new Map(), [FRI])).toEqual({ trainingDays: [FRI], additions: [item("d", FRI)] });
    expect(livePlan(data, WED, [], new Map(), [])!.trainingDays).toEqual([]);
  });

  it("is null with no saved plan", () => {
    expect(livePlan(undefined, WED, [], new Map())).toBeNull();
    expect(livePlan(emptyWeek(), WED, [], new Map())).toBeNull();
  });
});

describe("reconcilePlan", () => {
  const back = (exercise_id: string, date: string, sets = 3): CatchUpAddition => ({ ...item(exercise_id, date, sets), muscle: "Back", reason: "Brings Back to target" });
  const fresh = (additions: CatchUpAddition[], trainingDays = [...new Set(additions.map((a) => a.date))].sort(), unmet: { muscle: "Chest" | "Back"; sets: number }[] = []) => ({ trainingDays, additions, unmet });
  const none = () => false;

  it("changes nothing when the fresh plan still wants the same sets", () => {
    const saved = { trainingDays: [WED, FRI], additions: [item("bench", WED), back("row", FRI)] };
    const out = reconcilePlan(saved, fresh([item("fly", THU), back("pulldown", THU)], [THU]), none);
    expect(out).toEqual({ ...saved, unmet: [], changed: false });
  });

  it("trims sets of a muscle trained elsewhere since, the latest day first, and drops what reaches 0", () => {
    const saved = { trainingDays: [WED, THU, FRI], additions: [item("bench", WED, 3), item("fly", THU, 2), item("dip", FRI, 3)] };
    // Chest was trained on another day: only 4 sets are still behind.
    const out = reconcilePlan(saved, fresh([item("bench", WED, 4)]), none);
    expect(out.changed).toBe(true);
    expect(out.additions).toEqual([item("bench", WED, 3), item("fly", THU, 1)]);
    // Friday has nothing left on it, so it drops off.
    expect(out.trainingDays).toEqual([WED, THU]);
    expect(out.unmet).toEqual([]);
  });

  it("drops every suggestion for a muscle that is met now", () => {
    const saved = { trainingDays: [WED, FRI], additions: [item("bench", WED), back("row", FRI)] };
    const out = reconcilePlan(saved, fresh([back("row", FRI)]), none);
    expect(out.additions).toEqual([back("row", FRI)]);
  });

  it("never trims a suggestion that is added already", () => {
    const saved = { trainingDays: [WED, FRI], additions: [item("bench", WED), item("fly", FRI)] };
    const out = reconcilePlan(saved, fresh([]), (a) => a.date === FRI);
    expect(out.additions).toEqual([item("fly", FRI)]);
  });

  it("counts what is still behind but did not fit, so a muscle squeezed out of the fresh plan keeps its sets", () => {
    const saved = { trainingDays: [WED], additions: [item("bench", WED)] };
    const out = reconcilePlan(saved, fresh([], [WED], [{ muscle: "Chest", sets: 3 }]), none);
    expect(out).toEqual({ ...saved, unmet: [], changed: false });
  });

  it("plans the sets of a missed day again on the days the fresh plan uses", () => {
    // Tuesday (with 3 Back sets) was skipped and dropped off; Back is still 3 behind.
    const saved = { trainingDays: [WED, FRI], additions: [item("bench", WED), item("fly", FRI)] };
    const out = reconcilePlan(saved, fresh([item("bench", WED), item("fly", FRI), back("row", FRI)], [WED, FRI]), none);
    expect(out.changed).toBe(true);
    // The saved suggestions keep their day and exercise; the new one follows them.
    expect(out.additions).toEqual([item("bench", WED), item("fly", FRI), back("row", FRI)]);
    expect(out.trainingDays).toEqual([WED, FRI]);
  });

  it("tops up a saved suggestion of the same exercise, up to MAX_SETS", () => {
    const saved = { trainingDays: [FRI], additions: [back("row", FRI, 4)] };
    const out = reconcilePlan(saved, fresh([back("row", FRI, 6), back("pulldown", FRI, 2)]), none);
    expect(out.additions).toEqual([back("row", FRI, 6), back("pulldown", FRI, 2)]);
  });

  it("never tops a saved suggestion past the fresh plan's sets for that exercise (the per-exercise cap with the routine's sets)", () => {
    // Friday's routine already has Row: the fresh plan gives it only 4 more (8 in all), the rest on Pulldown.
    const saved = { trainingDays: [FRI], additions: [{ ...back("row", FRI, 3), in_routine: true }] };
    const out = reconcilePlan(saved, fresh([{ ...back("row", FRI, 4), in_routine: true }, back("pulldown", FRI, 4)]), none);
    expect(out.additions).toEqual([{ ...back("row", FRI, 4), in_routine: true }, back("pulldown", FRI, 4)]);
    // A saved suggestion already above that keeps its sets: a top-up never trims.
    const over = reconcilePlan({ trainingDays: [FRI], additions: [back("row", FRI, 5)] }, fresh([back("row", FRI, 4), back("pulldown", FRI, 4)]), none);
    expect(over.additions).toEqual([back("row", FRI, 5), back("pulldown", FRI, 3)]);
  });

  it("never puts more on a day than the fresh plan does", () => {
    // Friday already holds the 3 saved Chest sets, and the fresh plan gives it 3 sets in all.
    const saved = { trainingDays: [FRI], additions: [item("bench", FRI)] };
    const out = reconcilePlan(saved, fresh([back("row", FRI, 3)], [FRI], [{ muscle: "Chest", sets: 3 }]), none);
    expect(out.additions).toEqual([item("bench", FRI)]);
    expect(out.unmet).toEqual([{ muscle: "Back", sets: 3 }]);
  });

  it("adds no more new exercises to a day than the fresh plan does", () => {
    const saved = { trainingDays: [FRI], additions: [item("bench", FRI, 1)] };
    const out = reconcilePlan(saved, fresh([back("row", FRI, 2)]), (a) => a.exercise_id === "bench");
    // Bench is added (part of the day's routine now), so Row may join.
    expect(out.additions.map((a) => a.exercise_id)).toEqual(["bench", "row"]);
    const room = reconcilePlan({ trainingDays: [FRI], additions: [item("dip", FRI, 1)] }, fresh([item("dip", FRI, 1), back("row", FRI, 4)]), none);
    // The fresh plan puts two new exercises on Friday, so Row joins the saved Dip.
    expect(room.additions.map((a) => a.exercise_id)).toEqual(["dip", "row"]);
    const full = reconcilePlan({ trainingDays: [FRI], additions: [item("dip", FRI, 1)] }, fresh([back("row", FRI, 4)], [FRI], [{ muscle: "Chest", sets: 1 }]), none);
    // The fresh plan puts one new exercise on Friday and the saved Dip already takes that place.
    expect(full.additions).toEqual([item("dip", FRI, 1)]);
  });

  it("never lists an exercise twice on a day where it is added already", () => {
    const saved = { trainingDays: [FRI], additions: [item("bench", FRI, 2)] };
    const out = reconcilePlan(saved, fresh([item("bench", FRI, 2)]), () => true);
    expect(out.additions).toEqual([item("bench", FRI, 2)]);
    expect(out.changed).toBe(false);
  });

  it("uses a new day only while the plan stays within the fresh plan's day count", () => {
    const saved = { trainingDays: [WED], additions: [item("bench", WED)] };
    const twoDays = reconcilePlan(saved, fresh([item("bench", WED), back("row", THU)], [WED, THU]), none);
    expect(twoDays.trainingDays).toEqual([WED, THU]);
    expect(twoDays.additions).toEqual([item("bench", WED), back("row", THU)]);
    const oneDay = reconcilePlan(saved, fresh([back("row", THU)], [THU], [{ muscle: "Chest", sets: 3 }]), none);
    expect(oneDay.trainingDays).toEqual([WED]);
    expect(oneDay.additions).toEqual([item("bench", WED)]);
    expect(oneDay.unmet).toEqual([{ muscle: "Back", sets: 3 }]);
  });

  it("tops up a suggestion swapped to the fresh plan's exercise instead of listing it twice", () => {
    const saved = { trainingDays: [FRI], additions: [back("row", FRI, 2)] };
    const out = reconcilePlan(saved, fresh([back("pulldown", FRI, 4)]), none, { [`${FRI}|row`]: "pulldown" });
    expect(out.additions).toEqual([back("row", FRI, 4)]);
  });

  it("lets a top-up use a day freed by a trim, since an emptied day no longer counts", () => {
    const saved = { trainingDays: [WED, THU], additions: [item("bench", WED), item("fly", THU)] };
    // Chest needs only 3 now (Thursday empties), and Back 3 on Friday: still two days in all.
    const out = reconcilePlan(saved, fresh([item("bench", WED), back("row", FRI)], [WED, FRI]), none);
    expect(out.trainingDays).toEqual([WED, FRI]);
    expect(out.additions).toEqual([item("bench", WED), back("row", FRI)]);
  });

  it("keeps the saved plan's object untouched", () => {
    const saved = { trainingDays: [WED], additions: [item("bench", WED)] };
    reconcilePlan(saved, fresh([]), none);
    expect(saved.additions[0].sets).toBe(3);
  });
});

describe("saving a reconciled plan", () => {
  it("replaces the saved suggestions and keeps the swaps and Added marks", async () => {
    await savePlan(MON, { trainingDays: [WED, FRI], additions: [item("bench", WED), item("fly", FRI)] });
    await saveSwap(MON, FRI, "fly", "dip");
    await markDone(MON, [`${WED}|bench`]);
    await savePlan(MON, { trainingDays: [WED, FRI], additions: [item("bench", WED), item("fly", FRI, 1)] });
    expect((await row())!.data.plan!.additions[1].sets).toBe(3);
    await savePlan(MON, { trainingDays: [WED, FRI], additions: [item("bench", WED), item("fly", FRI, 1)] }, false, true);
    const data = (await row())!.data;
    expect(data.plan!.additions[1].sets).toBe(1);
    expect(data.swaps).toEqual({ [`${FRI}|fly`]: "dip" });
    expect(data.done).toEqual([`${WED}|bench`]);
  });

  it("keeps every Added mark, even of a day with no added record (a fresh plan keeps only those with one)", async () => {
    await savePlan(MON, { trainingDays: [WED, THU], additions: [item("bench", WED), item("row", THU)] });
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [] });
    await recordAdded(WED, id, [{ exercise_id: "bench", target_sets: 3, target_reps: "8" }], null, [`${WED}|bench`]);
    await markDone(MON, [`${THU}|row`]);
    await savePlan(MON, { trainingDays: [WED, THU], additions: [item("bench", WED), item("row", THU, 1)] }, false, true);
    expect((await row())!.data.done).toEqual([`${WED}|bench`, `${THU}|row`]);
    await savePlan(MON, { trainingDays: [FRI], additions: [item("dip", FRI)] }, true);
    expect((await row())!.data.done).toEqual([`${WED}|bench`]);
  });

  it("a pick from a reconciled plan saves it too", async () => {
    await savePlan(MON, { trainingDays: [WED], additions: [item("bench", WED)] });
    stashPlan(MON, { trainingDays: [WED, FRI], additions: [item("bench", WED), item("fly", FRI)] }, false, true);
    await saveSwap(MON, FRI, "fly", "dip");
    const data = (await row())!.data;
    expect(data.plan!.trainingDays).toEqual([WED, FRI]);
    expect(data.swaps).toEqual({ [`${FRI}|fly`]: "dip" });
  });
});

describe("copies", () => {
  it("mergeExtra adds sets to listed exercises and appends new ones", () => {
    expect(mergeExtra([{ exercise_id: "a", target_sets: 2, target_reps: "8" }], [{ exercise_id: "a", target_sets: 1, target_reps: "5" }, { exercise_id: "b", target_sets: 3, target_reps: "10" }])).toEqual([
      { exercise_id: "a", target_sets: 3, target_reps: "8" },
      { exercise_id: "b", target_sets: 3, target_reps: "10" },
    ]);
  });

  it("copyExercises keeps the routine's order and reps, then the new exercises", () => {
    expect(copyExercises([{ exercise_id: "a", target_sets: 3, target_reps: "6" }], [{ exercise_id: "b", target_sets: 2, target_reps: "10" }, { exercise_id: "a", target_sets: 1, target_reps: "8" }])).toEqual([
      { exercise_id: "a", target_sets: 4, target_reps: "6" },
      { exercise_id: "b", target_sets: 2, target_reps: "10" },
    ]);
  });

  it("routineSig changes with the name, the exercises or their targets", () => {
    const r = { name: "Push", exercises: [{ exercise_id: "a", target_sets: 3, target_reps: "8" }] } as Parameters<typeof routineSig>[0];
    expect(routineSig(r)).toBe(routineSig({ ...r }));
    expect(routineSig({ ...r, name: "Push 2" })).not.toBe(routineSig(r));
    expect(routineSig({ ...r, exercises: [{ ...r.exercises[0], target_sets: 4 }] } as typeof r)).not.toBe(routineSig(r));
  });
});

/** The user's routine planned on a day, then a "+ catch up" copy of it made for that day, as the card does. */
async function copyOn(date: string, extra = [{ exercise_id: "row", target_sets: 3, target_reps: "10" }]) {
  const base = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4, target_reps: "6-8" }] });
  await planDay(date, base);
  const routine = (await getRoutine(base))!;
  const copy = await createRoutine({ name: "Push + catch up", source: "ai", favorite: false, exercises: copyExercises(routine.exercises, extra) });
  await planDay(date, copy);
  await recordAdded(date, copy, extra, routine);
  return { base, copy };
}

describe("recordAdded", () => {
  it("records the original routine, its signature and the exercises added", async () => {
    const { base, copy } = await copyOn(FRI);
    const rec = (await row())!.data.added[FRI];
    expect(rec).toEqual({
      routine_id: copy,
      sets: 3,
      base_id: base,
      base_sig: routineSig((await getRoutine(base))!),
      copy_sig: routineSig((await getRoutine(copy))!),
      extra: [{ exercise_id: "row", target_sets: 3, target_reps: "10" }],
    });
  });

  it("marks extra sets on an exercise the original has (plus)", async () => {
    await copyOn(FRI, [{ exercise_id: "bench", target_sets: 2, target_reps: "8" }, { exercise_id: "row", target_sets: 3, target_reps: "10" }]);
    expect((await row())!.data.added[FRI].extra).toEqual([
      { exercise_id: "bench", target_sets: 2, target_reps: "8", plus: true },
      { exercise_id: "row", target_sets: 3, target_reps: "10" },
    ]);
  });

  it("a copy of a copy the user changed is never rebuilt", async () => {
    const { copy } = await copyOn(FRI);
    await updateRoutine(copy, { exercises: [{ exercise_id: "squat" }] });
    const next = await createRoutine({ name: "Push + catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "squat" }, { exercise_id: "fly" }] });
    await recordAdded(FRI, next, [{ exercise_id: "fly", target_sets: 2, target_reps: "12" }], (await getRoutine(copy))!);
    expect((await row())!.data.added[FRI].copy_sig).toBeUndefined();
  });

  it("a later copy of the copy carries the sets, the original and all the exercises added", async () => {
    const { base, copy } = await copyOn(FRI);
    const next = await createRoutine({ name: "Push + catch up", source: "ai", favorite: false, exercises: [] });
    await recordAdded(FRI, next, [{ exercise_id: "row", target_sets: 1, target_reps: "8" }, { exercise_id: "fly", target_sets: 2, target_reps: "12" }], (await getRoutine(copy))!);
    const rec = (await row())!.data.added[FRI];
    expect(rec.routine_id).toBe(next);
    expect(rec.sets).toBe(6);
    expect(rec.base_id).toBe(base);
    expect(rec.extra).toEqual([{ exercise_id: "row", target_sets: 4, target_reps: "10" }, { exercise_id: "fly", target_sets: 2, target_reps: "12" }]);
  });

  it("a free day's Catch up routine has no original", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "row" }] });
    await recordAdded(THU, id, [{ exercise_id: "row", target_sets: 3, target_reps: "8-12" }], null);
    expect((await row())!.data.added[THU]).toEqual({ routine_id: id, sets: 3 });
  });

  it("files a day under the week of the user's week start", async () => {
    await saveSettings({ weekStart: 0 });
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [] });
    await recordAdded(FRI, id, [{ exercise_id: "row", target_sets: 2, target_reps: "8" }], null);
    expect((await row("2026-10-11"))!.data.added[FRI].sets).toBe(2);
  });

  it("marks the parts it was given as added in the same write, each once, keeping those already marked", async () => {
    await markDone(MON, [`${THU}|row`]);
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "row" }] });
    const before = (await queued()).length;
    await recordAdded(THU, id, [{ exercise_id: "row", target_sets: 3, target_reps: "8" }], null, [`${THU}|row`, `${THU}|fly`, `${THU}|fly`]);
    expect((await row())!.data.done).toEqual([`${THU}|row`, `${THU}|fly`]);
    expect((await queued()).length).toBe(before + 1);
  });

  it("marks nothing without parts, as before", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [] });
    await recordAdded(THU, id, [{ exercise_id: "row", target_sets: 3, target_reps: "8" }], null);
    expect((await row())!.data.done).toEqual([]);
  });

  it("joins a caller's transaction: rolled back with it, nothing queued", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [] });
    const before = (await queued()).length;
    await expect(
      db.transaction("rw", [db.planned_days, db.catch_up_weeks, db.meta, db.outbox, db.routines, db.routine_exercises], async () => {
        await planDay(THU, id);
        await recordAdded(THU, id, [{ exercise_id: "row", target_sets: 3, target_reps: "8" }], null, [`${THU}|row`]);
        throw new Error("closed");
      }),
    ).rejects.toThrow("closed");
    expect(await row()).toBeUndefined();
    expect(await getDay(THU)).toBeUndefined();
    expect((await queued()).length).toBe(before);
  });
});

describe("moving the old browser-only data in", () => {
  it("moves this week's swaps and additions into the week, stamped oldest, queued, and removes the old copies", async () => {
    localStorage.setItem(LEGACY_SWAPS_KEY, JSON.stringify({ week: MON, swaps: { [`${FRI}|curl`]: "hammer" } }));
    await db.meta.put({ key: CATCH_UP_ADDED_KEY, value: { [FRI]: { routine_id: "r1", sets: 4 }, "2026-10-05": { routine_id: "old", sets: 2 }, [THU]: "junk" } });
    await moveLegacyCatchUp(NOW);
    const saved = (await row())!;
    expect(saved.data).toEqual({ plan: null, swaps: { [`${FRI}|curl`]: "hammer" }, added: { [FRI]: { routine_id: "r1", sets: 4 } }, done: [] });
    expect(saved.updated_at).toBe(LEGACY_RENAME_TIME);
    expect(await queued()).toEqual([MON]);
    expect(localStorage.getItem(LEGACY_SWAPS_KEY)).toBeNull();
    expect(await db.meta.get(CATCH_UP_ADDED_KEY)).toBeUndefined();
  });

  it("drops swaps of another week and writes nothing when nothing is left", async () => {
    localStorage.setItem(LEGACY_SWAPS_KEY, JSON.stringify({ week: "2026-10-05", swaps: { "2026-10-09|curl": "hammer" } }));
    await moveLegacyCatchUp(NOW);
    expect(await db.catch_up_weeks.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(localStorage.getItem(LEGACY_SWAPS_KEY)).toBeNull();
  });

  it("adds to a week already saved here without overwriting it", async () => {
    await saveSwap(MON, FRI, "curl", "preacher");
    const before = (await row())!.updated_at;
    localStorage.setItem(LEGACY_SWAPS_KEY, JSON.stringify({ week: MON, swaps: { [`${FRI}|curl`]: "hammer", [`${THU}|fly`]: "dip" } }));
    await moveLegacyCatchUp(NOW);
    const saved = (await row())!;
    expect(saved.data.swaps).toEqual({ [`${FRI}|curl`]: "preacher", [`${THU}|fly`]: "dip" });
    expect(Date.parse(saved.updated_at)).toBeGreaterThan(Date.parse(before));
  });

  it("does nothing with no old data, and survives broken storage", async () => {
    await moveLegacyCatchUp(NOW);
    localStorage.setItem(LEGACY_SWAPS_KEY, "{not json");
    await moveLegacyCatchUp(NOW);
    expect(await db.catch_up_weeks.count()).toBe(0);
  });
});

describe("addedStands", () => {
  it("is true while the routine Catch up planned on the day is still planned there", async () => {
    const { copy } = await copyOn(FRI);
    const data = (await row())!.data;
    expect(addedStands(data, await db.planned_days.toArray(), FRI)).toBe(true);
    expect(addedStands(data, await db.planned_days.toArray(), THU)).toBe(false);
    await clearDay(FRI);
    expect(addedStands(data, await db.planned_days.toArray(), FRI)).toBe(false);
    await planDay(FRI, copy);
    await db.planned_days.update((await getDay(FRI))!.id, { status: "skipped" });
    expect(addedStands(data, await db.planned_days.toArray(), FRI)).toBe(false);
    expect(addedStands(null, [], FRI)).toBe(false);
  });
});

describe("addedMuscles", () => {
  const back = (exercise_id: string, date: string): CatchUpAddition => ({ ...item(exercise_id, date), muscle: "Back" });
  const quads = (exercise_id: string, date: string): CatchUpAddition => ({ ...item(exercise_id, date), muscle: "Quads" });
  const week = (over: Partial<CatchUpWeekData> = {}): CatchUpWeekData => ({
    ...emptyWeek(),
    plan: { trainingDays: [WED, FRI], additions: [item("bench", WED), back("row", WED), quads("squat", FRI)] },
    added: { [WED]: { routine_id: "cu-wed", sets: 6 }, [FRI]: { routine_id: "cu-fri", sets: 3 } },
    ...over,
  });
  const planned = [day(WED, "planned", "cu-wed"), day(FRI, "planned", "cu-fri")];

  it("lists each muscle of the parts marked added, once", () => {
    expect(addedMuscles(week({ done: [`${WED}|bench`, `${WED}|row`, `${FRI}|squat`] }), planned).sort()).toEqual(["Back", "Chest", "Quads"]);
    expect(addedMuscles(week({ plan: { trainingDays: [WED], additions: [item("bench", WED), item("fly", WED)] }, done: [`${WED}|bench`, `${WED}|fly`] }), planned)).toEqual(["Chest"]);
    expect(addedMuscles(week({ done: [`${WED}|bench`] }), planned)).toEqual(["Chest"]);
  });

  it("skips a day whose add no longer stands, and is empty with no plan", () => {
    const done = [`${WED}|bench`, `${FRI}|squat`];
    expect(addedMuscles(week({ done }), [day(WED, "planned", "cu-wed"), day(FRI, "skipped", "cu-fri")])).toEqual(["Chest"]);
    expect(addedMuscles(week({ done }), [])).toEqual([]);
    expect(addedMuscles(week({ plan: null, done }), planned)).toEqual([]);
    expect(addedMuscles(null, planned)).toEqual([]);
  });

  it("counts a swapped suggestion by its pick's part, under the muscle it was for", () => {
    const swaps = { [`${FRI}|squat`]: "leg-press" };
    expect(addedMuscles(week({ swaps, done: [`${FRI}|leg-press|squat`] }), planned)).toEqual(["Quads"]);
    expect(addedMuscles(week({ swaps, done: [`${FRI}|squat`] }), planned)).toEqual([]);
  });
});

describe("rebuilding a copy when its routine is edited", () => {
  it("rebuilds the copy from the edited routine plus the extra sets, and records it", async () => {
    const { base, copy } = await copyOn(FRI, [{ exercise_id: "bench", target_sets: 2, target_reps: "8" }, { exercise_id: "row", target_sets: 3, target_reps: "10" }]);
    await updateRoutine(base, { name: "Push A", exercises: [{ exercise_id: "fly", target_sets: 3, target_reps: "12" }, { exercise_id: "bench", target_sets: 5, target_reps: "5" }] });
    const rebuilt = (await getRoutine(copy))!;
    expect(rebuilt.name).toBe("Push A + catch up");
    expect(rebuilt.source).toBe("ai");
    expect(rebuilt.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])).toEqual([["fly", 3, "12"], ["bench", 7, "5"], ["row", 3, "10"]]);
    expect((await row())!.data.added[FRI].base_sig).toBe(routineSig((await getRoutine(base))!));
    // The day still plans the copy; the original is unchanged by the rebuild.
    expect((await getDay(FRI))!.routine_id).toBe(copy);
    expect((await getRoutine(base))!.name).toBe("Push A");
  });

  it("leaves the copy alone for a link-only change, a day already trained or past, or another routine", async () => {
    const { base, copy } = await copyOn(FRI);
    const before = (await getRoutine(copy))!.exercises.map((e) => e.id);
    await updateRoutine(base, { split_day_id: "day-1" });
    expect((await getRoutine(copy))!.exercises.map((e) => e.id)).toEqual(before);
    await db.planned_days.update((await getDay(FRI))!.id, { status: "done" });
    await updateRoutine(base, { exercises: [{ exercise_id: "fly" }] });
    expect((await getRoutine(copy))!.exercises.map((e) => e.id)).toEqual(before);
    await db.planned_days.update((await getDay(FRI))!.id, { status: "planned" });
    await rebuildCopiesOf(base, new Date(2026, 9, 17, 9));
    expect((await getRoutine(copy))!.exercises.map((e) => e.id)).toEqual(before);
    await rebuildCopiesOf("other", NOW);
    expect((await getRoutine(copy))!.exercises.map((e) => e.id)).toEqual(before);
  });

  it("rebuilds a copy that was moved to another day", async () => {
    const { base, copy } = await copyOn(THU);
    // Moved from Thursday to Saturday: the copy now sits on Saturday.
    await db.planned_days.update((await getDay(THU))!.id, { status: "moved", moved_to: "2026-10-17" });
    await db.planned_days.put({ ...day("2026-10-17", "planned", copy), id: "d-sat" });
    await updateRoutine(base, { exercises: [{ exercise_id: "fly", target_sets: 3, target_reps: "12" }] });
    expect((await getRoutine(copy))!.exercises.map((e) => e.exercise_id)).toEqual(["fly", "row"]);
  });

  it("leaves a copy the user changed themselves as they made it", async () => {
    const { base, copy } = await copyOn(FRI);
    await updateRoutine(copy, { exercises: [{ exercise_id: "squat", target_sets: 5, target_reps: "5" }] });
    await updateRoutine(base, { exercises: [{ exercise_id: "fly" }] });
    expect((await getRoutine(copy))!.exercises.map((e) => e.exercise_id)).toEqual(["squat"]);
  });

  it("extra sets on an exercise removed from the original go with it; added exercises stay", async () => {
    const { base, copy } = await copyOn(FRI, [{ exercise_id: "bench", target_sets: 2, target_reps: "8" }, { exercise_id: "row", target_sets: 3, target_reps: "10" }]);
    await updateRoutine(base, { exercises: [{ exercise_id: "fly", target_sets: 3, target_reps: "12" }] });
    expect((await getRoutine(copy))!.exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["fly", 3], ["row", 3]]);
    // Rebuilt again after another edit: the record follows the rebuilt copy.
    await updateRoutine(base, { exercises: [{ exercise_id: "fly", target_sets: 4, target_reps: "12" }] });
    expect((await getRoutine(copy))!.exercises.map((e) => [e.exercise_id, e.target_sets])).toEqual([["fly", 4], ["row", 3]]);
  });

  it("never touches a routine of the user's own named like a copy", async () => {
    const base = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench" }] });
    const mine = await createRoutine({ name: "Push + catch up", source: "manual", exercises: [{ exercise_id: "row" }] });
    await planDay(FRI, mine);
    await recordAdded(FRI, mine, [{ exercise_id: "row", target_sets: 3, target_reps: "8" }], (await getRoutine(base))!);
    await updateRoutine(base, { exercises: [{ exercise_id: "fly" }] });
    expect((await getRoutine(mine))!.exercises.map((e) => e.exercise_id)).toEqual(["row"]);
  });

  it("an edit inside a caller's transaction rebuilds once that commits", async () => {
    const { base, copy } = await copyOn(FRI);
    await db.transaction("rw", [db.routines, db.routine_exercises, db.outbox, db.meta], async () => {
      await updateRoutine(base, { exercises: [{ exercise_id: "fly", target_sets: 2, target_reps: "10" }] });
    });
    await vi.waitFor(async () => expect((await getRoutine(copy))!.exercises.map((e) => e.exercise_id)).toEqual(["fly", "row"]));
  });
});

describe("tidying copies once the week is over", () => {
  it("points the days back to the original, deletes the copy and keeps the logged workout", async () => {
    const { base, copy } = await copyOn(FRI);
    const moved = { ...day("2026-10-17", "planned", copy), id: "d-sat" };
    await db.planned_days.put(moved);
    await db.workouts.put({ id: "w1", started_at: new Date(2026, 9, 16, 9).toISOString(), ended_at: new Date(2026, 9, 16, 10).toISOString(), notes: "Push", routine_id: copy });
    await db.outbox.clear();
    await tidyCopies(NEXT_WED);
    expect((await getDay(FRI))!.routine_id).toBe(base);
    expect((await getDay("2026-10-17"))!.routine_id).toBe(base);
    expect(await getRoutine(copy)).toBeUndefined();
    expect(await getRoutine(base)).toBeDefined();
    expect(await db.workouts.get("w1")).toBeDefined();
    const sent = (await db.outbox.toArray()).map((i) => `${i.op} ${i.table}`);
    expect(sent).toContain("upsert planned_days");
    expect(sent).toContain("delete routines");
    // Running again changes nothing.
    await db.outbox.clear();
    await tidyCopies(NEXT_WED);
    expect(await db.outbox.count()).toBe(0);
  });

  it("never rewrites a day trained, skipped or moved, keeps the copy while one names it, and leaves a day moved into a later week", async () => {
    const { base, copy } = await copyOn(FRI);
    await db.planned_days.update((await getDay(FRI))!.id, { status: "done", workout_id: "w1" });
    await db.planned_days.put({ ...day("2026-10-20", "planned", copy), id: "d-next" });
    await db.planned_days.put({ ...day(THU, "skipped", copy), id: "d-thu" });
    await db.outbox.clear();
    await tidyCopies(NEXT_WED);
    expect((await getDay(FRI))!).toMatchObject({ routine_id: copy, status: "done" });
    expect((await getDay(THU))!.routine_id).toBe(copy);
    expect((await getDay("2026-10-20"))!.routine_id).toBe(copy);
    expect(await getRoutine(copy)).toBeDefined();
    expect((await db.outbox.toArray()).filter((i) => i.table === "planned_days")).toEqual([]);
    expect(await getRoutine(base)).toBeDefined();
  });

  it("does nothing while the week is still on", async () => {
    const { copy } = await copyOn(FRI);
    await tidyCopies(new Date(2026, 9, 18, 23, 59));
    expect(await getRoutine(copy)).toBeDefined();
    expect((await getDay(FRI))!.routine_id).toBe(copy);
  });

  it("keeps the copy when its original was deleted, or a workout in progress was started from it", async () => {
    const { base, copy } = await copyOn(FRI);
    await startWorkout({ routineId: copy, name: "Push + catch up" });
    await tidyCopies(NEXT_WED);
    expect(await getRoutine(copy)).toBeDefined();
    await db.active.clear();
    await db.routines.delete(base);
    await tidyCopies(NEXT_WED);
    expect(await getRoutine(copy)).toBeDefined();
    expect((await getDay(FRI))!.routine_id).toBe(copy);
  });

  it("leaves old copies with no record alone", async () => {
    const copy = await createRoutine({ name: "Legs + catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "squat" }] });
    await planDay(FRI, copy);
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "row" }] });
    await planDay(THU, id);
    await recordAdded(THU, id, [{ exercise_id: "row", target_sets: 3, target_reps: "8" }], null);
    await tidyCatchUp(NEXT_WED);
    expect(await getRoutine(copy)).toBeDefined();
    expect(await getRoutine(id)).toBeDefined();
    expect((await getDay(FRI))!.routine_id).toBe(copy);
  });

  it("tidyCatchUp moves the old data in first and never rejects", async () => {
    localStorage.setItem(LEGACY_SWAPS_KEY, JSON.stringify({ week: MON, swaps: { [`${FRI}|curl`]: "hammer" } }));
    await tidyCatchUp(NOW);
    expect((await row())!.data.swaps).toEqual({ [`${FRI}|curl`]: "hammer" });
    const spy = vi.spyOn(db.catch_up_weeks, "toArray").mockRejectedValueOnce(new Error("boom"));
    await expect(tidyCatchUp(NOW)).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
