import { describe, expect, it } from "vitest";
import type { Exercise } from "../exercises";
import { SMALL_MUSCLES, type Equipment, type MuscleGroup } from "../muscles";
import { SMALL_MUSCLES as AI_SMALL_MUSCLES } from "../ai/goal-targets";
import type { PlannedDayRow } from "../offline/db";
import { preferredIds } from "../favorites";
import {
  CATCH_UP_NAME,
  MAX_PER_DAY,
  MAX_SETS,
  MAX_SETS_PER_DAY,
  MAX_ADDED_SETS_PER_DAY,
  MAX_ADDED_SETS_FREE_DAY,
  MAX_CATCH_UP_SETS_PER_EXERCISE,
  TOP_MUSCLES,
  bigFirst,
  usedByDay,
  historyCounts,
  isCatchUpRoutine,
  loggedByDay,
  pickTrainingDays,
  planCatchUp,
  sessionsThisWeek,
  splitSets,
  type CatchUpInput,
} from "../catchUp";

const ex = (id: string, muscle: MuscleGroup, equipment: Equipment = "Barbell"): Exercise => ({
  id,
  name: id,
  muscle_groups: [muscle],
  secondary_groups: [],
  equipment,
  category: "strength",
  mechanic: "compound",
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
});

const CATALOGUE = [
  ex("bench", "Chest"),
  ex("db-fly", "Chest", "Dumbbell"),
  ex("push-up", "Chest", "Bodyweight"),
  ex("row", "Back"),
  ex("squat", "Quads"),
  ex("leg-press", "Quads", "Machine/Cable"),
  ex("hip-thrust", "Glutes"),
  ex("curl", "Biceps", "Dumbbell"),
];

// Week of Mon 12 Oct 2026; "today" is Wednesday.
const TUE = "2026-10-13";
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const SAT = "2026-10-17";
const SUN = "2026-10-18";
const DAYS = [WED, THU, FRI, SAT, SUN];

const row = (date: string, routine_id: string | null, status: PlannedDayRow["status"] = "planned"): PlannedDayRow => ({
  id: `row-${date}`,
  date,
  routine_id,
  status,
  workout_id: null,
  skip_reason: null,
  skip_note: null,
  moved_to: null,
  moved_from: null,
  created_at: "2026-10-12T00:00:00.000Z",
});

const routine = (name: string, ids: string[], sets = 1) => ({ name, exercises: ids.map((exercise_id) => ({ exercise_id, target_sets: sets })) });

/** A routine with no exercises: its day counts as having a routine (6-set add cap), unlike a free day. */
const BLANK = new Map([["blank", routine("Blank", [])]]);
const blank = (date: string) => row(date, "blank");

const input = (over: Partial<CatchUpInput> = {}): CatchUpInput => ({
  behind: [{ muscle: "Chest", remaining: 6 }],
  days: DAYS,
  planned: [],
  sessionsPerWeek: 3,
  sessionsDone: 0,
  routines: new Map(),
  catalogue: CATALOGUE,
  history: new Map(),
  favorites: [],
  ...over,
});

describe("splitSets", () => {
  it("splits into near-equal pieces of at most 3", () => {
    expect(splitSets(7)).toEqual([3, 2, 2]);
    expect(splitSets(3)).toEqual([3]);
    expect(splitSets(1)).toEqual([1]);
    expect(splitSets(10)).toEqual([3, 3, 2, 2]);
  });
  it("returns nothing for zero, negative or invalid", () => {
    expect(splitSets(0)).toEqual([]);
    expect(splitSets(-2)).toEqual([]);
    expect(splitSets(NaN)).toEqual([]);
  });
});

describe("pickTrainingDays", () => {
  it("uses every planned day left, even beyond the sessions wanted", () => {
    const planned = [row(WED, "a"), row(THU, "b"), row(FRI, "c"), row(SAT, "d")];
    expect(pickTrainingDays(DAYS, planned, 3)).toEqual([WED, THU, FRI, SAT]);
  });

  it("counts a marked gym day with no routine as a training day", () => {
    expect(pickTrainingDays(DAYS, [row(THU, null)], 1)).toEqual([THU]);
  });

  it("tops up with free days spread across the week until the sessions left are reached", () => {
    expect(pickTrainingDays(DAYS, [], 3)).toEqual([WED, FRI, SUN]);
    expect(pickTrainingDays(DAYS, [row(FRI, "a")], 3)).toEqual([WED, FRI, SUN]);
    expect(pickTrainingDays(DAYS, [row(WED, "a")], 2)).toEqual([WED, SUN]);
  });

  it("never uses a done, skipped or moved day", () => {
    const planned = [row(WED, "a", "done"), row(THU, "b", "skipped"), row(FRI, "c", "moved")];
    expect(pickTrainingDays(DAYS, planned, 3)).toEqual([SAT, SUN]);
  });

  it("returns nothing when no sessions are left and nothing is planned", () => {
    expect(pickTrainingDays(DAYS, [], 0)).toEqual([]);
  });

  it("does not add more days than are left", () => {
    expect(pickTrainingDays([SAT, SUN], [], 3)).toEqual([SAT, SUN]);
  });

  it("skips days with a workout already logged", () => {
    expect(pickTrainingDays(DAYS, [row(THU, null)], 2, new Set([WED, THU]))).toEqual([FRI, SUN]);
  });
});

describe("planCatchUp: training days", () => {
  it("plans only on the sessions left (3 a week, 1 done leaves 2 days)", () => {
    const plan = planCatchUp(input({ sessionsDone: 1 }));
    expect(plan.trainingDays).toEqual([WED, SUN]);
    expect(plan.additions.every((a) => plan.trainingDays.includes(a.date))).toBe(true);
  });

  it("reports no sessions left when the week is done and nothing is planned", () => {
    const plan = planCatchUp(input({ sessionsDone: 3 }));
    expect(plan).toMatchObject({ trainingDays: [], additions: [], noSessionsLeft: true, sessionsReached: true });
  });

  it("reports no days left, not sessions reached, when the remaining days are skipped or done", () => {
    const planned = [row(WED, null, "done"), ...[THU, FRI, SAT, SUN].map((d) => row(d, null, "skipped"))];
    const plan = planCatchUp(input({ sessionsDone: 1, planned }));
    expect(plan).toMatchObject({ trainingDays: [], additions: [], noSessionsLeft: true, sessionsReached: false });
  });

  it("does not use a day with a workout already logged, planned or not", () => {
    const logged = new Map([[WED, ["row"]], [FRI, ["squat"]]]);
    const plan = planCatchUp(input({ sessionsDone: 1, sessionsPerWeek: 7, planned: [row(FRI, null)], logged }));
    expect(plan.trainingDays).toEqual([THU, SAT, SUN]);
  });

  it("reports no days left when today is the last day and a workout is already logged", () => {
    const plan = planCatchUp(input({ days: [SUN], sessionsDone: 1, logged: new Map([[SUN, ["row"]]]) }));
    expect(plan).toMatchObject({ trainingDays: [], noSessionsLeft: true, sessionsReached: false });
  });

  it("still plans on a day the user planned after reaching their sessions", () => {
    const plan = planCatchUp(input({ sessionsDone: 3, planned: [row(FRI, null)] }));
    expect(plan.noSessionsLeft).toBe(false);
    expect(plan.trainingDays).toEqual([FRI]);
    expect(plan.additions.length).toBeGreaterThan(0);
  });

  it("never plans on a finished day", () => {
    const plan = planCatchUp(input({ planned: [row(WED, "x", "done")], sessionsPerWeek: 7 }));
    expect(plan.trainingDays).not.toContain(WED);
  });
});

describe("planCatchUp: a closed day (today, late)", () => {
  const routines = new Map([["push", routine("Push", ["bench"], 4)]]);
  const base = { routines, planned: [row(WED, "push")], sessionsPerWeek: 2, behind: [{ muscle: "Chest" as const, remaining: 4 }, { muscle: "Back" as const, remaining: 3 }] };

  it("still counts its planned routine and session, and places nothing on it", () => {
    const open = planCatchUp(input(base));
    const late = planCatchUp(input({ ...base, closed: WED }));
    expect(late.covered).toEqual(open.covered);
    expect(late.covered).toEqual([{ muscle: "Chest", sets: 4 }]);
    expect(late.trainingDays).toEqual(open.trainingDays);
    expect(late.additions.length).toBeGreaterThan(0);
    expect(late.additions.some((a) => a.date === WED)).toBe(false);
  });

  it("still counts for recovery spacing", () => {
    const planned = [row(WED, "push"), row(THU, null), row(SAT, null)];
    const plan = planCatchUp(input({ routines, planned, sessionsPerWeek: 3, closed: WED, behind: [{ muscle: "Chest", remaining: 7 }] }));
    expect(plan.additions.map((a) => a.date)).toEqual([SAT]);
  });

  it("is never picked as a free day", () => {
    expect(pickTrainingDays(DAYS, [], 1, new Set(), WED)).toEqual([THU]);
    expect(planCatchUp(input({ days: [SUN], closed: SUN }))).toMatchObject({ trainingDays: [], noSessionsLeft: true, sessionsReached: false });
  });

  it("leaves what does not fit as unmet when it is the only day", () => {
    const plan = planCatchUp(input({ ...base, sessionsPerWeek: 1, closed: WED }));
    expect(plan.additions).toEqual([]);
    expect(plan.unmet).toEqual([{ muscle: "Back", sets: 3 }]);
  });
});

describe("planCatchUp: using the user's routines", () => {
  it("puts chest work on the day whose routine trains chest and adds sets to the exercise already there", () => {
    const routines = new Map([
      ["push", routine("Push", ["bench"])],
      ["legs", routine("Legs", ["squat"])],
    ]);
    const plan = planCatchUp(input({ planned: [row(WED, "legs"), row(FRI, "push")], routines, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions).toHaveLength(1);
    // The routine already has 1 chest set planned, so 2 of the 3 missing sets are added.
    expect(plan.additions[0]).toMatchObject({ exercise_id: "bench", date: FRI, sets: 2, muscle: "Chest" });
    expect(plan.additions[0].in_routine).toBe(true);
    expect(plan.additions[0].reason).toBe("Brings Chest to target");
  });

  it("prefers a free day over a routine that does not train the muscle", () => {
    const routines = new Map([["legs", routine("Legs", ["squat"])]]);
    const plan = planCatchUp(input({ planned: [row(WED, "legs"), row(FRI, null)], routines, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions[0].date).toBe(FRI);
  });

  it("offers an exercise from the user's routines before the generic ranking", () => {
    // push-up is a poor generic pick; it is in a routine on another day, so it is the user's own.
    const routines = new Map([["other", routine("Other", ["push-up"])]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, null)], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions[0].exercise_id).toBe("push-up");
  });

  it("then prefers what the user logs most, then favourites, then the catalogue ranking", () => {
    const base = { planned: [row(WED, null)], behind: [{ muscle: "Chest" as MuscleGroup, remaining: 3 }] };
    const logged = planCatchUp(input({ ...base, history: new Map([["db-fly", 9], ["push-up", 2]]) }));
    expect(logged.additions[0].exercise_id).toBe("db-fly");
    const faved = planCatchUp(input({ ...base, favorites: ["push-up"] }));
    expect(faved.additions[0].exercise_id).toBe("push-up");
    const generic = planCatchUp(input(base));
    expect(generic.additions[0].exercise_id).toBe("bench");
  });

  it("does not learn from earlier catch-up routines", () => {
    const routines = new Map([["old", routine(`Push${" + catch up"}`, ["push-up"])]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, null)], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions[0].exercise_id).toBe("bench");
  });

  it("still sees a catch-up copy as the routine planned on that day", () => {
    const routines = new Map([["copy", routine("Push + catch up", ["bench"])]]);
    const plan = planCatchUp(input({ routines, planned: [row(FRI, "copy")], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions[0]).toMatchObject({ exercise_id: "bench", date: FRI });
  });
});

describe("planCatchUp: sets already planned", () => {
  const push = (sets: number) => new Map([["push", routine("Push", ["bench"], sets)]]);

  it("subtracts the sets planned on training days from what is still needed", () => {
    const plan = planCatchUp(input({ routines: push(4), planned: [row(FRI, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 10 }] }));
    expect(plan.covered).toEqual([{ muscle: "Chest", sets: 4 }]);
    expect(plan.additions.reduce((n, a) => n + a.sets, 0) + plan.unmet.reduce((n, u) => n + u.sets, 0)).toBe(6);
  });

  it("adds nothing for a muscle the planned routines already cover, and caps covered at what was needed", () => {
    const plan = planCatchUp(input({ routines: push(8), planned: [row(FRI, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions).toEqual([]);
    expect(plan.unmet).toEqual([]);
    expect(plan.covered).toEqual([{ muscle: "Chest", sets: 3 }]);
    expect(plan.noSessionsLeft).toBe(false);
  });

  it("still plans the other muscles when one is covered", () => {
    const plan = planCatchUp(
      input({ routines: push(8), planned: [row(FRI, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 3 }, { muscle: "Back", remaining: 3 }] }),
    );
    expect(plan.additions.map((a) => a.muscle)).toEqual(["Back"]);
  });

  it("counts every primary muscle of a planned exercise", () => {
    const both = { ...ex("pull-up", "Back"), muscle_groups: ["Back", "Biceps"] as MuscleGroup[] };
    const routines = new Map([["pull", routine("Pull", ["pull-up"], 4)]]);
    const plan = planCatchUp(input({ catalogue: [both], routines, planned: [row(FRI, "pull")], sessionsPerWeek: 1, behind: [{ muscle: "Back", remaining: 6 }, { muscle: "Biceps", remaining: 2 }] }));
    expect(plan.covered).toEqual([{ muscle: "Back", sets: 4 }, { muscle: "Biceps", sets: 2 }]);
  });

  it("ignores routines on days that are done, skipped or not planned", () => {
    const routines = new Map([["push", routine("Push", ["bench"], 8)], ["old", routine("Old", ["bench"], 8)]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "push", "done"), row(THU, "old", "skipped")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.covered).toEqual([]);
    expect(plan.additions.length).toBeGreaterThan(0);
  });

  it("reports nothing covered when no planned routine trains a behind muscle", () => {
    const plan = planCatchUp(input({ routines: push(4), planned: [row(FRI, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Back", remaining: 3 }] }));
    expect(plan.covered).toEqual([]);
  });

  it("counts an earlier catch-up copy planned on the day, so a second look does not add the same sets again", () => {
    const routines = new Map([["copy", routine("Push + catch up", ["bench"], 6)]]);
    const plan = planCatchUp(input({ routines, planned: [row(FRI, "copy")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 6 }] }));
    expect(plan.additions).toEqual([]);
    expect(plan.covered).toEqual([{ muscle: "Chest", sets: 6 }]);
  });
});

describe("planCatchUp: variety", () => {
  // "bar-extension" sorts before "pushdown", so it is the first pick unless variety changes it.
  const catalogue = [ex("bar-extension", "Triceps"), ex("pushdown", "Triceps", "Machine/Cable"), ex("bench", "Chest")];

  it("prefers equipment the day does not use yet among the top picks", () => {
    const routines = new Map([["push", routine("Push", ["bench"])]]);
    const plan = planCatchUp(input({ catalogue, routines, planned: [row(FRI, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Triceps", remaining: 3 }] }));
    expect(plan.additions[0].exercise_id).toBe("pushdown");
  });

  it("falls back to the first pick when every option uses equipment the day already has", () => {
    const same = [ex("bar-extension", "Triceps"), ex("close-grip", "Triceps"), ex("bench", "Chest")];
    const routines = new Map([["push", routine("Push", ["bench"])]]);
    const plan = planCatchUp(input({ catalogue: same, routines, planned: [row(FRI, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Triceps", remaining: 3 }] }));
    expect(plan.additions).toHaveLength(1);
    expect(plan.additions[0].exercise_id).toBe("bar-extension");
  });

  it("does not change the pick on a day with nothing planned", () => {
    const plan = planCatchUp(input({ catalogue, planned: [row(WED, null)], sessionsPerWeek: 1, behind: [{ muscle: "Triceps", remaining: 3 }] }));
    expect(plan.additions).toHaveLength(1);
    expect(plan.additions[0].exercise_id).toBe("bar-extension");
  });
});

describe("planCatchUp: exercises that hit two muscles", () => {
  const pullUp = { ...ex("weighted-pull-up", "Back"), muscle_groups: ["Back", "Biceps"] as MuscleGroup[] };

  it("credits every primary muscle of a placed exercise and says so in the reason", () => {
    const plan = planCatchUp(input({ catalogue: [pullUp], planned: [row(WED, null)], sessionsPerWeek: 1, behind: [{ muscle: "Back", remaining: 3 }, { muscle: "Biceps", remaining: 3 }] }));
    expect(plan.additions).toHaveLength(1);
    expect(plan.additions[0]).toMatchObject({ exercise_id: "weighted-pull-up", muscle: "Back", sets: 3 });
    expect(plan.additions[0].reason).toBe("Brings Back to target, also Biceps");
    expect(plan.additions[0].also).toEqual(["Biceps"]);
    expect(plan.unmet).toEqual([]);
  });

  it("only credits the sets the other muscle still needs", () => {
    const plan = planCatchUp(input({ catalogue: [pullUp, ex("curl", "Biceps", "Dumbbell")], planned: [row(WED, null), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Back", remaining: 6 }, { muscle: "Biceps", remaining: 4 }] }));
    const biceps = plan.additions.filter((a) => a.muscle === "Biceps").reduce((n, a) => n + a.sets, 0);
    const back = plan.additions.filter((a) => a.muscle === "Back").reduce((n, a) => n + a.sets, 0);
    expect(back).toBe(6);
    // The pull-up sets cover biceps too, so at most the remaining 4 biceps sets are covered in total.
    expect(biceps + Math.min(back, 4)).toBeGreaterThanOrEqual(4);
    expect(plan.unmet).toEqual([]);
  });

  it("when slots are short, prefers the exercise that covers two behind muscles so more muscles fit", () => {
    const catalogue = [ex("row", "Back"), pullUp, ex("curl", "Biceps", "Dumbbell"), ex("squat", "Quads"), ex("leg-press", "Quads"), ex("hip-thrust", "Glutes"), ex("bench", "Chest"), ex("press", "Shoulders")];
    // Five exercises planned leave one slot for Back and Biceps, so the pull-up has to carry both.
    const routines = new Map([["five", routine("Five", ["squat", "leg-press", "hip-thrust", "bench", "press"])]]);
    const behind: CatchUpInput["behind"] = [{ muscle: "Back", remaining: 3 }, { muscle: "Biceps", remaining: 3 }];
    const plan = planCatchUp(input({ catalogue, routines, behind, planned: [row(WED, "five")], sessionsPerWeek: 1 }));
    expect(plan.additions).toEqual([expect.objectContaining({ exercise_id: "weighted-pull-up", muscle: "Back", sets: 3, also: ["Biceps"] })]);
    expect(plan.unmet).toEqual([]);
  });

  it("adds at most six sets to one day, shared 2, 2 and 2 by the top 3 of six muscles behind", () => {
    const catalogue = [ex("row", "Back"), ex("curl", "Biceps", "Dumbbell"), ex("dip", "Triceps"), ex("squat", "Quads"), ex("hip-thrust", "Glutes"), ex("bench", "Chest")];
    const behind: CatchUpInput["behind"] = (["Back", "Biceps", "Triceps", "Quads", "Glutes", "Chest"] as MuscleGroup[]).map((muscle) => ({ muscle, remaining: 3 }));
    const plan = planCatchUp(input({ catalogue, behind, routines: BLANK, planned: [blank(WED)], sessionsPerWeek: 1 }));
    expect(plan.additions.map((a) => [a.exercise_id, a.sets])).toEqual([["row", 2], ["curl", 2], ["dip", 2]]);
    // What is left of the top 3, and everything else behind, is listed as not fitting this week.
    expect(plan.unmet).toEqual([
      { muscle: "Back", sets: 1 }, { muscle: "Biceps", sets: 1 }, { muscle: "Triceps", sets: 1 },
      { muscle: "Quads", sets: 3 }, { muscle: "Glutes", sets: 3 }, { muscle: "Chest", sets: 3 },
    ]);
  });

  it("counts the day's routine toward the six exercises, and extra sets on its exercises are fine", () => {
    const catalogue = [ex("bench", "Chest"), ex("row", "Back"), ex("squat", "Quads"), ex("curl", "Biceps", "Dumbbell"), ex("hip-thrust", "Glutes"), ex("dip", "Triceps"), ex("press", "Shoulders")];
    const routines = new Map([["six", routine("Six", ["bench", "row", "squat", "curl", "hip-thrust", "dip"])]]);
    // 1 set of each is planned, so Chest and Back still need 2 each: more sets on bench and row.
    const plan = planCatchUp(input({ catalogue, routines, behind: [{ muscle: "Chest", remaining: 3 }, { muscle: "Back", remaining: 3 }], planned: [row(WED, "six")], sessionsPerWeek: 1 }));
    expect(plan.additions.map((a) => [a.exercise_id, a.sets, a.in_routine])).toEqual([["bench", 2, true], ["row", 2, true]]);
    expect(plan.unmet).toEqual([]);
  });

  it("with plenty of slots, keeps the user's own order of exercises", () => {
    const catalogue = [ex("row", "Back"), pullUp];
    const routines = new Map([["other", routine("Other", ["row"])]]);
    const plan = planCatchUp(input({ catalogue, routines, behind: [{ muscle: "Back", remaining: 3 }], planned: [row(WED, null)], sessionsPerWeek: 1 }));
    expect(plan.additions[0].exercise_id).toBe("row");
  });

  it("marks sets added to an exercise already in the day's routine", () => {
    const routines = new Map([["push", routine("Push", ["bench"])]]);
    const plan = planCatchUp(input({ routines, planned: [row(FRI, "push"), row(WED, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 3 }, { muscle: "Quads", remaining: 3 }] }));
    expect(plan.additions.find((a) => a.muscle === "Chest")!.in_routine).toBe(true);
    expect(plan.additions.find((a) => a.muscle === "Quads")!.in_routine).toBe(false);
  });
});

describe("planCatchUp: rules for picks", () => {
  it("skips disliked exercises", () => {
    const plan = planCatchUp(input({ planned: [row(WED, null)], dislikedIds: ["bench"], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions[0].exercise_id).not.toBe("bench");
  });

  it("only uses equipment the user has (bodyweight always allowed)", () => {
    const plan = planCatchUp(input({ planned: [row(WED, null)], equipment: ["Dumbbell"], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions.map((a) => a.exercise_id)).not.toContain("bench");
    expect(["db-fly", "push-up"]).toContain(plan.additions[0].exercise_id);
  });

  it("treats an empty equipment list as no restriction", () => {
    const plan = planCatchUp(input({ planned: [row(WED, null)], equipment: [], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions[0].exercise_id).toBe("bench");
  });

  it("never puts more than MAX_PER_DAY additions on a day", () => {
    const behind: CatchUpInput["behind"] = [
      { muscle: "Chest", remaining: 30 },
      { muscle: "Back", remaining: 30 },
      { muscle: "Quads", remaining: 30 },
      { muscle: "Glutes", remaining: 30 },
      { muscle: "Biceps", remaining: 30 },
    ];
    const plan = planCatchUp(input({ behind, planned: [row(WED, null), row(FRI, null)] }));
    for (const d of plan.trainingDays) expect(plan.additions.filter((a) => a.date === d).length).toBeLessThanOrEqual(MAX_PER_DAY);
    expect(plan.unmet.length).toBeGreaterThan(0);
  });

  it("never exceeds the per-day cap even when one muscle has several pieces and many exercises", () => {
    const many = [...CATALOGUE, ex("glute-a", "Glutes"), ex("glute-b", "Glutes"), ex("glute-c", "Glutes"), ex("glute-d", "Glutes")];
    const behind: CatchUpInput["behind"] = [
      { muscle: "Glutes", remaining: 60 },
      { muscle: "Chest", remaining: 60 },
    ];
    const plan = planCatchUp(input({ catalogue: many, behind, planned: [row(WED, null), row(FRI, null)], sessionsPerWeek: 2 }));
    for (const d of plan.trainingDays) expect(plan.additions.filter((a) => a.date === d).length).toBeLessThanOrEqual(MAX_PER_DAY);
    const placed = plan.additions.reduce((n, a) => n + a.sets, 0);
    expect(placed + plan.unmet.reduce((n, u) => n + u.sets, 0)).toBe(120);
    expect(plan.unmet.length).toBeGreaterThan(0);
  });

  it("counts only the sets it really adds when an exercise hits the per-exercise cap", () => {
    const routines = new Map([["push", routine("Push", ["bench"])]]);
    const plan = planCatchUp(input({ routines, catalogue: [ex("bench", "Chest")], planned: [row(FRI, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 10 }] }));
    expect(plan.additions).toHaveLength(1);
    expect(plan.additions[0].sets).toBe(MAX_SETS);
    expect(plan.unmet).toEqual([{ muscle: "Chest", sets: 9 - MAX_SETS }]); // 1 of the 10 is already planned
  });

  it("caps sets per exercise and spreads the rest to another day", () => {
    const routines = new Map([["push", routine("Push", ["bench"])]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "push"), row(FRI, null)], behind: [{ muscle: "Chest", remaining: 12 }] }));
    for (const a of plan.additions) expect(a.sets).toBeLessThanOrEqual(MAX_SETS);
    expect(new Set(plan.additions.map((a) => a.date)).size).toBeGreaterThan(1);
    // 1 of the 12 sets is already planned in the routine.
    expect(plan.additions.reduce((n, a) => n + a.sets, 0) + plan.unmet.reduce((n, u) => n + u.sets, 0)).toBe(11);
  });

  it("never lists the same exercise twice on one day", () => {
    const plan = planCatchUp(input({ planned: [row(WED, null)], behind: [{ muscle: "Chest", remaining: 12 }] }));
    const ids = plan.additions.map((a) => `${a.date}:${a.exercise_id}`);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("does not add an exercise to a day whose routine has it unless as more sets", () => {
    const routines = new Map([["push", routine("Push", ["bench", "db-fly"])]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "push")], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(["bench", "db-fly"]).toContain(plan.additions[0].exercise_id);
  });

  it("reports sets it could not place when no exercise trains the muscle", () => {
    const plan = planCatchUp(input({ behind: [{ muscle: "Calves", remaining: 5 }], planned: [row(WED, null)] }));
    expect(plan.additions).toEqual([]);
    expect(plan.unmet).toEqual([{ muscle: "Calves", sets: 5 }]);
  });

  it("handles nothing behind, an empty catalogue and no history", () => {
    expect(planCatchUp(input({ behind: [] })).additions).toEqual([]);
    const plan = planCatchUp(input({ catalogue: [] }));
    expect(plan.additions).toEqual([]);
    expect(plan.unmet).toEqual([{ muscle: "Chest", sets: 6 }]);
  });

  it("plans the most important muscle first when room is short", () => {
    const behind: CatchUpInput["behind"] = [
      { muscle: "Glutes", remaining: 3 },
      { muscle: "Chest", remaining: 3 },
    ];
    const plan = planCatchUp(input({ behind, planned: [row(WED, null)] }));
    expect(plan.additions.map((a) => a.muscle)).toEqual(["Glutes", "Chest"]);
  });
});

describe("planCatchUp: sets per day", () => {
  // Row, squat and bench at `sets` each: 3 x 8 = 24 sets is exactly the cap.
  const heavy = (sets: number) => new Map([["heavy", routine("Heavy", ["row", "squat", "bench"], sets)]]);
  const total = (p: ReturnType<typeof planCatchUp>) => p.additions.reduce((n, a) => n + a.sets, 0);

  it("is 24 sets", () => {
    expect(MAX_SETS_PER_DAY).toBe(24);
  });

  it("skips a day at the cap, even for extra sets, and spills the sets to the next day", () => {
    const plan = planCatchUp(input({ routines: heavy(8), planned: [row(WED, "heavy"), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 11 }] }));
    expect(plan.covered).toEqual([{ muscle: "Chest", sets: 8 }]);
    expect(plan.additions).toHaveLength(1);
    expect(plan.additions[0]).toMatchObject({ exercise_id: "bench", date: FRI, sets: 3, in_routine: false });
    expect(plan.unmet).toEqual([]);
  });

  it("keeps the old placement on a day under the cap", () => {
    // 15 planned sets: the chest sets still go to the push exercise on that day, as before.
    const plan = planCatchUp(input({ routines: heavy(5), planned: [row(WED, "heavy"), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 8 }] }));
    expect(plan.additions).toEqual([{ exercise_id: "bench", muscle: "Chest", date: WED, sets: 3, reason: "Brings Chest to target", in_routine: true, also: [] }]);
  });

  it("fills a day up to the cap, sharing the last sets, then reports the rest as unmet", () => {
    // 21 planned sets: 3 more bring the day to 24. That is less than a 3-set piece each, so they share 1 set at a time.
    const plan = planCatchUp(input({ routines: heavy(7), planned: [row(WED, "heavy")], sessionsPerWeek: 1, behind: [{ muscle: "Biceps", remaining: 6 }, { muscle: "Glutes", remaining: 3 }] }));
    expect(plan.additions).toEqual([expect.objectContaining({ exercise_id: "curl", date: WED, sets: 2 }), expect.objectContaining({ exercise_id: "hip-thrust", date: WED, sets: 1 })]);
    expect(plan.unmet).toEqual([{ muscle: "Biceps", sets: 4 }, { muscle: "Glutes", sets: 2 }]);
  });

  it("does not push a day at 23 sets to 26: the piece goes whole to a day with room", () => {
    // Row 8, squat 8, bench 7 = 23 sets on Wednesday; Friday is free.
    const routines = new Map([["heavy", { name: "Heavy", exercises: [{ exercise_id: "row", target_sets: 8 }, { exercise_id: "squat", target_sets: 8 }, { exercise_id: "bench", target_sets: 7 }] }]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "heavy"), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 10 }] }));
    expect(plan.additions).toEqual([expect.objectContaining({ exercise_id: "bench", date: FRI, sets: 3, in_routine: false })]);
    expect(plan.unmet).toEqual([]);
  });

  it("puts only what fits on the last day with room and reports the rest as unmet", () => {
    // 23 sets on the only day: one set of a 3-set piece fits.
    const routines = new Map([["heavy", { name: "Heavy", exercises: [{ exercise_id: "row", target_sets: 8 }, { exercise_id: "squat", target_sets: 8 }, { exercise_id: "bench", target_sets: 7 }] }]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "heavy")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 10 }] }));
    expect(plan.additions).toEqual([expect.objectContaining({ exercise_id: "bench", date: WED, sets: 1, in_routine: true })]);
    expect(plan.unmet).toEqual([{ muscle: "Chest", sets: 2 }]);
  });

  it("caps extra sets on an addition already on the day", () => {
    // Five exercises at 4 sets = 20. A chest pick (3 sets) makes the day full at 23, so the second chest piece can
    // only add sets to that exercise, and only one more fits.
    const routines = new Map([["heavy", routine("Heavy", ["row", "squat", "leg-press", "hip-thrust", "curl"], 4)]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "heavy")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 6 }] }));
    expect(plan.additions).toEqual([expect.objectContaining({ muscle: "Chest", date: WED, sets: 4 })]);
    expect(20 + plan.additions[0].sets).toBe(MAX_SETS_PER_DAY);
    expect(plan.unmet).toEqual([{ muscle: "Chest", sets: 2 }]);
  });

  it("reports every set as unmet when every day is at the cap", () => {
    const routines = new Map([...heavy(8), ["heavy2", routine("Heavy 2", ["row", "squat", "bench"], 8)]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "heavy"), row(FRI, "heavy2")], sessionsPerWeek: 2, behind: [{ muscle: "Biceps", remaining: 6 }, { muscle: "Glutes", remaining: 3 }] }));
    expect(plan.additions).toEqual([]);
    expect(plan.unmet).toEqual([{ muscle: "Biceps", sets: 6 }, { muscle: "Glutes", sets: 3 }]);
    expect(plan.noSessionsLeft).toBe(false);
  });

  it("never plans a day past either cap with a new exercise or extra sets", () => {
    const behind: CatchUpInput["behind"] = (["Chest", "Back", "Quads", "Glutes", "Biceps"] as MuscleGroup[]).map((muscle) => ({ muscle, remaining: 30 }));
    const plan = planCatchUp(input({ routines: heavy(6), behind, planned: [row(WED, "heavy"), row(FRI, null)], sessionsPerWeek: 2 }));
    // Wednesday's 18 planned sets plus 6 reach the 24-set cap; Friday has no routine, so the plan may add 12.
    const added = (d: string) => plan.additions.filter((a) => a.date === d).reduce((n, a) => n + a.sets, 0);
    expect(18 + added(WED)).toBe(MAX_SETS_PER_DAY);
    expect(added(FRI)).toBe(MAX_ADDED_SETS_FREE_DAY);
    expect(total(plan) + plan.unmet.reduce((n, u) => n + u.sets, 0) + plan.covered.reduce((n, c) => n + c.sets, 0)).toBe(150);
  });
});

describe("planCatchUp: recovery", () => {
  const push = new Map([["push", routine("Push", ["bench"])]]);

  it("puts a second piece on a day that is not next to the first", () => {
    const plan = planCatchUp(input({ planned: [row(WED, null), row(THU, null), row(SAT, null)], behind: [{ muscle: "Chest", remaining: 6 }] }));
    expect(plan.trainingDays).toEqual([WED, THU, SAT]);
    expect(plan.additions.map((a) => a.date)).toEqual([WED, SAT]);
  });

  it("stacks a second piece on the same day rather than the day after", () => {
    const plan = planCatchUp(input({ planned: [row(WED, null), row(THU, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 6 }] }));
    expect(plan.additions.map((a) => a.date)).toEqual([WED, WED]);
    expect(plan.unmet).toEqual([]);
  });

  it("avoids the day after a done workout that trained the muscle", () => {
    const plan = planCatchUp(input({ routines: push, planned: [row(TUE, "push", "done"), row(WED, null), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions).toHaveLength(1);
    expect(plan.additions[0].date).toBe(FRI);
  });

  it("avoids the day before or after a planned routine that trains the muscle", () => {
    // Wednesday's routine trains chest but is at the set cap, so Thursday (next to it) loses to Saturday.
    const routines = new Map([["heavy", routine("Heavy", ["row", "squat", "bench"], 8)]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "heavy"), row(THU, null), row(SAT, null)], behind: [{ muscle: "Chest", remaining: 11 }] }));
    expect(plan.additions.map((a) => a.date)).toEqual([SAT]);
    const before = planCatchUp(input({ routines, planned: [row(TUE, null), row(WED, "heavy"), row(SAT, null)], days: [TUE, ...DAYS], behind: [{ muscle: "Chest", remaining: 11 }] }));
    expect(before.additions.map((a) => a.date)).toEqual([SAT]);
  });

  it("avoids the day after an unplanned workout that trained the muscle", () => {
    const logged = new Map([[TUE, ["bench"]]]);
    const plan = planCatchUp(input({ logged, planned: [row(WED, null), row(FRI, null)], sessionsPerWeek: 3, sessionsDone: 1, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions).toHaveLength(1);
    expect(plan.additions[0].date).toBe(FRI);
  });

  it("does not count a missed day that was only planned, never done", () => {
    // Tuesday was planned but not trained, so Wednesday is still the first choice.
    const plan = planCatchUp(input({ routines: push, planned: [row(TUE, "push"), row(WED, null), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions[0].date).toBe(WED);
  });

  it("still uses the day next to it when nothing else fits", () => {
    const only = planCatchUp(input({ routines: push, planned: [row(TUE, "push", "done"), row(WED, null)], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(only.additions).toEqual([expect.objectContaining({ date: WED, sets: 3 })]);
    expect(only.unmet).toEqual([]);
    // The other day is at the set cap, so the day after the chest workout is used.
    const routines = new Map([...push, ["heavy", routine("Heavy", ["row", "squat", "hip-thrust"], 8)]]);
    const capped = planCatchUp(input({ routines, planned: [row(TUE, "push", "done"), row(WED, null), row(FRI, "heavy")], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(capped.additions).toEqual([expect.objectContaining({ date: WED, sets: 3 })]);
  });

  it("keeps the day whose routine trains the muscle first, even next to another one", () => {
    const routines = new Map([["push", routine("Push", ["bench"])], ["push2", routine("Push 2", ["bench"])]]);
    const plan = planCatchUp(input({ routines, planned: [row(WED, "push"), row(THU, "push2"), row(SAT, null)], behind: [{ muscle: "Chest", remaining: 5 }] }));
    expect(plan.additions.every((a) => a.date === WED && a.exercise_id === "bench" && a.in_routine)).toBe(true);
  });
});

describe("planCatchUp: sharing little room", () => {
  // An 18-set leg day: room for 6 more sets, none of them leg work.
  const legs = new Map([["legs", routine("Legs", ["squat", "leg-press", "hip-thrust"], 6)]]);
  const oneDay = { routines: legs, planned: [row(WED, "legs")], sessionsPerWeek: 1 };
  const setsFor = (p: ReturnType<typeof planCatchUp>, m: MuscleGroup) => p.additions.filter((a) => a.muscle === m).reduce((n, a) => n + a.sets, 0);
  const catalogue = [...CATALOGUE, ex("pulldown", "Back", "Machine/Cable"), ex("neck-curl", "Neck", "Bodyweight")];

  it("shares the room one piece per muscle per round instead of the first muscle taking it all", () => {
    // Before: Chest took both pieces (6 sets) and Back got none.
    const plan = planCatchUp(input({ ...oneDay, behind: [{ muscle: "Chest", remaining: 6 }, { muscle: "Back", remaining: 6 }] }));
    expect(setsFor(plan, "Chest")).toBe(3);
    expect(setsFor(plan, "Back")).toBe(3);
    expect(plan.unmet).toEqual([{ muscle: "Chest", sets: 3 }, { muscle: "Back", sets: 3 }]);
  });

  it("goes round again while there is room, so pieces still add up as before", () => {
    const plan = planCatchUp(input({ planned: [row(WED, null), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 6 }, { muscle: "Back", remaining: 3 }] }));
    expect(setsFor(plan, "Chest")).toBe(6);
    expect(setsFor(plan, "Back")).toBe(3);
    expect(plan.unmet).toEqual([]);
  });

  it("places big muscles before small ones, whatever order they come in, but each top muscle gets a share", () => {
    // Back goes first though Neck is listed first. Since the top-3 change, every top muscle gets a piece
    // before any gets a second (before it was Back 5, Neck 1).
    const plan = planCatchUp(input({ ...oneDay, catalogue, behind: [{ muscle: "Neck", remaining: 7 }, { muscle: "Back", remaining: 7 }] }));
    expect(plan.additions[0].muscle).toBe("Back");
    expect(setsFor(plan, "Back")).toBe(3);
    expect(setsFor(plan, "Neck")).toBe(3);
    // Unmet keeps the order the muscles came in.
    expect(plan.unmet.map((u) => u.muscle)).toEqual(["Neck", "Back"]);
  });

  it("gives a small muscle the room the big ones leave", () => {
    const plan = planCatchUp(input({ catalogue, planned: [row(WED, null)], sessionsPerWeek: 1, behind: [{ muscle: "Neck", remaining: 3 }, { muscle: "Back", remaining: 3 }] }));
    expect(setsFor(plan, "Back")).toBe(3);
    expect(setsFor(plan, "Neck")).toBe(3);
  });

  it("keeps a focus muscle first even when it is small", () => {
    const plan = planCatchUp(input({ ...oneDay, catalogue, focus: ["Neck"], behind: [{ muscle: "Neck", remaining: 7 }, { muscle: "Back", remaining: 7 }] }));
    expect(setsFor(plan, "Neck")).toBe(3);
    expect(setsFor(plan, "Back")).toBe(3);
  });

  it("puts a focus muscle before a big one that comes first in the list", () => {
    // Back (focus) goes first. Since the top-3 change both get a piece (before it was Back 6, Chest 0).
    const plan = planCatchUp(input({ ...oneDay, catalogue, focus: ["Back"], behind: [{ muscle: "Chest", remaining: 6 }, { muscle: "Back", remaining: 6 }] }));
    expect(plan.additions[0].muscle).toBe("Back");
    expect(setsFor(plan, "Back")).toBe(3);
    expect(setsFor(plan, "Chest")).toBe(3);
  });

  it("gives the room a focus muscle's first piece leaves to its next pieces before a big one's", () => {
    // Two free days: 12 sets. Each gets a first piece of 3, then Back (focus) takes its rest before Chest.
    const plan = planCatchUp(input({ catalogue, focus: ["Back"], routines: BLANK, planned: [blank(WED), blank(FRI)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 9 }, { muscle: "Back", remaining: 9 }] }));
    expect(setsFor(plan, "Back")).toBe(9);
    expect(setsFor(plan, "Chest")).toBe(3);
  });
});

describe("planCatchUp: asking for less", () => {
  const free3 = { planned: [row(WED, null), row(FRI, null), row(SUN, null)], sessionsPerWeek: 3 };
  const catalogue = [...CATALOGUE, ex("calf-raise", "Calves", "Machine/Cable"), ex("press", "Shoulders")];
  const planned = (p: ReturnType<typeof planCatchUp>) => [...new Set(p.additions.map((a) => a.muscle))].sort();
  const behind: CatchUpInput["behind"] = [
    { muscle: "Calves", remaining: 8 },
    { muscle: "Chest", remaining: 3 },
    { muscle: "Back", remaining: 6 },
    { muscle: "Quads", remaining: 5 },
    { muscle: "Glutes", remaining: 4 },
  ];

  it("plans only the top 3 muscles: big ones furthest behind, and lists the rest as unmet", () => {
    expect(TOP_MUSCLES).toBe(3);
    const plan = planCatchUp(input({ ...free3, catalogue, behind }));
    expect(planned(plan)).toEqual(["Back", "Glutes", "Quads"]);
    // The muscles left out are listed in full (the planned ones may leave a set over when days fill up).
    expect(plan.unmet.filter((u) => u.muscle === "Calves" || u.muscle === "Chest")).toEqual([{ muscle: "Calves", sets: 8 }, { muscle: "Chest", sets: 3 }]);
  });

  it("muscles Catch up already added for keep their places: met ones use them up, so the rest still do not fit", () => {
    // Back, Glutes and Quads were added and are now covered (they are no longer behind): nothing more is planned.
    const after = planCatchUp(input({ ...free3, catalogue, behind: behind.filter((b) => b.muscle === "Calves" || b.muscle === "Chest"), added: ["Back", "Glutes", "Quads"] }));
    expect(after.additions).toEqual([]);
    expect(after.unmet).toEqual([{ muscle: "Calves", sets: 8 }, { muscle: "Chest", sets: 3 }]);
    // Without the record, the two left over would get the places.
    expect(planned(planCatchUp(input({ ...free3, catalogue, behind: behind.filter((b) => b.muscle === "Calves" || b.muscle === "Chest") })))).toEqual(["Calves", "Chest"]);
  });

  it("a muscle already added for that still needs sets comes first; one met place leaves room for one more", () => {
    // Glutes was added and is met; Calves was added and still needs sets, so it goes ahead of the big muscles.
    const plan = planCatchUp(input({ ...free3, catalogue, behind: behind.filter((b) => b.muscle !== "Glutes"), added: ["Glutes", "Calves"] }));
    expect(planned(plan)).toEqual(["Back", "Calves"]);
    expect(plan.unmet.filter((u) => u.muscle === "Chest" || u.muscle === "Quads")).toEqual([{ muscle: "Chest", sets: 3 }, { muscle: "Quads", sets: 5 }]);
  });

  it("takes focus muscles first, even small ones", () => {
    const plan = planCatchUp(input({ ...free3, catalogue, behind, focus: ["Calves"] }));
    expect(planned(plan)).toEqual(["Back", "Calves", "Quads"]);
  });

  it("gives a small muscle a place only when fewer than 3 big ones are behind", () => {
    const plan = planCatchUp(input({ ...free3, catalogue, behind: [{ muscle: "Calves", remaining: 3 }, { muscle: "Chest", remaining: 3 }] }));
    expect(planned(plan)).toEqual(["Calves", "Chest"]);
    expect(plan.unmet).toEqual([]);
  });

  it("does not give a place to a muscle no usable exercise trains", () => {
    const plan = planCatchUp(input({ ...free3, behind: [{ muscle: "Shoulders", remaining: 9 }, ...behind] }));
    expect(planned(plan)).toEqual(["Back", "Glutes", "Quads"]);
    expect(plan.unmet.filter((u) => u.muscle === "Shoulders" || u.muscle === "Chest")).toEqual([{ muscle: "Shoulders", sets: 9 }, { muscle: "Chest", sets: 3 }]);
  });

  it("counts sets already planned before ranking who is furthest behind", () => {
    // Back is furthest behind on paper, but Friday's routine already covers 5 of its 6 sets.
    const routines = new Map([["pull", routine("Pull", ["row"], 5)]]);
    const plan = planCatchUp(input({ ...free3, catalogue, routines, planned: [row(WED, null), row(FRI, "pull"), row(SUN, null)], behind: behind.map((b) => (b.muscle === "Calves" ? { ...b, remaining: 0 } : b)).filter((b) => b.remaining > 0).concat({ muscle: "Shoulders", remaining: 2 }) }));
    expect(planned(plan)).toEqual(["Chest", "Glutes", "Quads"]);
    expect(plan.unmet.map((u) => u.muscle)).toEqual(["Back", "Shoulders"]);
  });

  it("adds at most 6 sets a day, the routine's own sets not counted", () => {
    expect(MAX_ADDED_SETS_PER_DAY).toBe(6);
    const routines = new Map([["push", routine("Push", ["bench"], 4)], ...BLANK]);
    const plan = planCatchUp(input({ ...free3, catalogue, routines, planned: [row(WED, "push"), blank(FRI), blank(SUN)], behind: [{ muscle: "Chest", remaining: 30 }, { muscle: "Back", remaining: 30 }, { muscle: "Quads", remaining: 30 }] }));
    for (const d of plan.trainingDays) expect(plan.additions.filter((a) => a.date === d).reduce((n, a) => n + a.sets, 0)).toBe(MAX_ADDED_SETS_PER_DAY);
  });

  describe("sharing little room among the top 3", () => {
    const top3 = [{ muscle: "Chest" as MuscleGroup, remaining: 6 }, { muscle: "Back" as MuscleGroup, remaining: 6 }, { muscle: "Quads" as MuscleGroup, remaining: 6 }];
    const setsFor = (p: ReturnType<typeof planCatchUp>, m: MuscleGroup) => p.additions.filter((a) => a.muscle === m).reduce((n, a) => n + a.sets, 0);

    it("on one day, gives each top muscle 2 sets instead of two muscles 3 and the third none", () => {
      const plan = planCatchUp(input({ catalogue, behind: top3, routines: BLANK, planned: [blank(WED)], sessionsPerWeek: 1 }));
      expect(["Chest", "Back", "Quads"].map((m) => setsFor(plan, m as MuscleGroup))).toEqual([2, 2, 2]);
      expect(plan.unmet).toEqual(top3.map((t) => ({ muscle: t.muscle, sets: 4 })));
    });

    it("on two days, keeps full 3-set pieces since there is room for one each", () => {
      const plan = planCatchUp(input({ catalogue, behind: top3, routines: BLANK, planned: [blank(WED), blank(FRI)], sessionsPerWeek: 2 }));
      expect(plan.additions.every((a) => a.sets % 3 === 0)).toBe(true);
      for (const m of ["Chest", "Back", "Quads"] as MuscleGroup[]) expect(setsFor(plan, m)).toBeGreaterThanOrEqual(3);
      expect(plan.additions.reduce((n, a) => n + a.sets, 0)).toBe(12);
      for (const d of [WED, FRI]) expect(plan.additions.filter((a) => a.date === d).reduce((n, a) => n + a.sets, 0)).toBe(MAX_ADDED_SETS_PER_DAY);
    });

    it("a muscle needing fewer sets takes only those, and the others use what is left", () => {
      const behind = [{ muscle: "Chest" as MuscleGroup, remaining: 1 }, ...top3.slice(1)];
      const plan = planCatchUp(input({ catalogue, behind, routines: BLANK, planned: [blank(WED)], sessionsPerWeek: 1 }));
      // Back and Quads come first (furthest behind): 2 each, Chest its 1, then the last set goes round again.
      expect(setsFor(plan, "Chest")).toBe(1);
      expect(setsFor(plan, "Back") + setsFor(plan, "Quads")).toBe(5);
      expect(Math.min(setsFor(plan, "Back"), setsFor(plan, "Quads"))).toBe(2);
      expect(plan.unmet.some((u) => u.muscle === "Chest")).toBe(false);
    });

    it("keeps 3-set pieces on one day when the top muscles need few enough sets", () => {
      const plan = planCatchUp(input({ catalogue, behind: [{ muscle: "Chest", remaining: 3 }, { muscle: "Back", remaining: 3 }], planned: [row(WED, null)], sessionsPerWeek: 1 }));
      expect(plan.additions.map((a) => a.sets)).toEqual([3, 3]);
      expect(plan.unmet).toEqual([]);
    });

    it("splitSets takes a smaller piece size", () => {
      expect(splitSets(6, 2)).toEqual([2, 2, 2]);
      expect(splitSets(7, 2)).toEqual([2, 2, 2, 1]);
      expect(splitSets(1, 2)).toEqual([1]);
    });
  });

  describe("sets Catch up already added", () => {
    it("count against a day's 6, and a day that used them all is offered nothing", () => {
      const base = { catalogue, behind: [{ muscle: "Chest" as MuscleGroup, remaining: 9 }], routines: BLANK, planned: [blank(WED), blank(FRI)], sessionsPerWeek: 2 };
      const full = planCatchUp(input({ ...base, used: new Map([[WED, 6]]) }));
      expect(full.additions.filter((a) => a.date === WED)).toEqual([]);
      const some = planCatchUp(input({ ...base, used: new Map([[WED, 4]]) }));
      expect(some.additions.filter((a) => a.date === WED).reduce((n, a) => n + a.sets, 0)).toBeLessThanOrEqual(2);
    });

    it("leave no 7th exercise for a day already added to", () => {
      const six = new Map([["six", routine("Six", ["bench", "row", "squat", "curl", "hip-thrust", "leg-press"])]]);
      const plan = planCatchUp(input({ catalogue, routines: six, planned: [row(WED, "six")], sessionsPerWeek: 1, used: new Map([[WED, 2]]), behind: [{ muscle: "Shoulders", remaining: 3 }] }));
      expect(plan.additions).toEqual([]);
      expect(plan.unmet).toEqual([{ muscle: "Shoulders", sets: 3 }]);
    });

    it("usedByDay counts a day only while its recorded routine is still planned there, plus live sets", () => {
      const rec = { [WED]: { routine_id: "cu1", sets: 6 }, [FRI]: { routine_id: "cu2", sets: 4 }, [SAT]: { routine_id: "cu3", sets: 2 } };
      // Friday was re-planned with another routine, Saturday was cleared.
      const planned = [row(WED, "cu1"), row(FRI, "mine")];
      expect(usedByDay(rec, planned)).toEqual(new Map([[WED, 6]]));
      expect(usedByDay(rec, [row(WED, "cu1", "done")])).toEqual(new Map());
      expect(usedByDay(rec, planned, new Map([[WED, 2], [THU, 3]]))).toEqual(new Map([[WED, 8], [THU, 3]]));
    });
  });

  describe("a day already at 6 exercises", () => {
    const six = new Map([["six", routine("Six", ["bench", "row", "squat", "curl", "hip-thrust", "leg-press"])]]);
    const cat = [...catalogue, ex("calf-raise-2", "Calves")];

    it("takes one more new exercise when a top muscle would otherwise get nothing", () => {
      const plan = planCatchUp(input({ catalogue: cat, routines: six, planned: [row(WED, "six")], sessionsPerWeek: 1, behind: [{ muscle: "Shoulders", remaining: 3 }] }));
      expect(plan.additions).toEqual([expect.objectContaining({ exercise_id: "press", date: WED, sets: 3, in_routine: false })]);
      expect(plan.unmet).toEqual([]);
    });

    it("takes only one: a second muscle with nothing is left as unmet", () => {
      const plan = planCatchUp(input({ catalogue: cat, routines: six, planned: [row(WED, "six")], sessionsPerWeek: 1, behind: [{ muscle: "Shoulders", remaining: 2 }, { muscle: "Calves", remaining: 2 }] }));
      expect(plan.additions.map((a) => a.exercise_id)).toEqual(["press"]);
      expect(plan.unmet).toEqual([{ muscle: "Calves", sets: 2 }]);
    });

    it("takes no seventh exercise when the muscle already got sets elsewhere", () => {
      const plan = planCatchUp(input({ catalogue: cat, routines: six, planned: [row(WED, "six"), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Shoulders", remaining: 3 }] }));
      expect(plan.additions).toEqual([expect.objectContaining({ exercise_id: "press", date: FRI })]);
    });
  });
});

describe("planCatchUp: free days, exercise cap, history, spacing and credit", () => {
  const sum = (p: ReturnType<typeof planCatchUp>, d: string) => p.additions.filter((a) => a.date === d).reduce((n, a) => n + a.sets, 0);
  const wide: CatchUpInput["behind"] = (["Chest", "Back", "Quads"] as MuscleGroup[]).map((muscle) => ({ muscle, remaining: 30 }));

  it("lets a day with no routine take 12 added sets and a day with a routine only 6", () => {
    expect(MAX_ADDED_SETS_FREE_DAY).toBe(12);
    const free = planCatchUp(input({ catalogue: CATALOGUE, behind: wide, planned: [row(WED, null)], sessionsPerWeek: 1 }));
    expect(sum(free, WED)).toBe(MAX_ADDED_SETS_FREE_DAY);
    const withRoutine = planCatchUp(input({ catalogue: CATALOGUE, behind: wide, routines: BLANK, planned: [blank(WED)], sessionsPerWeek: 1 }));
    expect(sum(withRoutine, WED)).toBe(MAX_ADDED_SETS_PER_DAY);
  });

  it("keeps the free-day 12 after a first add, counting the earlier adds against it", () => {
    // After an add the free day is planned with the routine Catch up made, named "Catch up", holding 4 added sets.
    const routines = new Map([["cu", routine("Catch up", ["bench"], 4)]]);
    const base = { catalogue: CATALOGUE, behind: wide, routines, planned: [row(WED, "cu")], sessionsPerWeek: 1 };
    expect(sum(planCatchUp(input({ ...base, used: new Map([[WED, 4]]) })), WED)).toBe(MAX_ADDED_SETS_FREE_DAY - 4);
    expect(planCatchUp(input({ ...base, used: new Map([[WED, 12]]) })).additions).toEqual([]);
  });

  it("keeps 6 on a day whose routine is the user's own or a '+ catch up' copy of it", () => {
    for (const name of ["Push", "Push + catch up"]) {
      const routines = new Map([["r", routine(name, ["bench"], 4)]]);
      const plan = planCatchUp(input({ catalogue: CATALOGUE, behind: wide, routines, planned: [row(WED, "r")], sessionsPerWeek: 1, used: new Map([[WED, 4]]) }));
      expect(sum(plan, WED)).toBe(MAX_ADDED_SETS_PER_DAY - 4);
    }
  });

  it("stops a second addition to one exercise at 8 sets with its routine target", () => {
    // Bench is planned at 3. The first piece adds 3 (6 total), the next piece may add only 2 more.
    const routines = new Map([["push", routine("Push", ["bench"], 3)], ...BLANK]);
    const plan = planCatchUp(input({ catalogue: [CATALOGUE[0]], routines, planned: [row(WED, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 20 }] }));
    const bench = plan.additions.filter((a) => a.exercise_id === "bench");
    expect(bench).toHaveLength(1);
    expect(3 + bench[0].sets).toBeLessThanOrEqual(MAX_CATCH_UP_SETS_PER_EXERCISE);
    expect(bench[0].sets).toBe(5);
  });

  it("keeps the extra seventh-exercise pass under every cap", () => {
    const six = new Map([["six", routine("Six", ["bench", "row", "squat", "curl", "hip-thrust", "leg-press"], 3)]]);
    const cat = [...CATALOGUE, ex("press", "Shoulders")];
    const plan = planCatchUp(input({ catalogue: cat, routines: six, planned: [row(WED, "six")], sessionsPerWeek: 1, behind: [{ muscle: "Shoulders", remaining: 30 }] }));
    const press = plan.additions.filter((a) => a.exercise_id === "press");
    expect(press).toHaveLength(1);
    expect(press[0].sets).toBeLessThanOrEqual(MAX_SETS);
    expect(18 + sum(plan, WED)).toBeLessThanOrEqual(MAX_SETS_PER_DAY);
    expect(sum(plan, WED)).toBeLessThanOrEqual(MAX_ADDED_SETS_PER_DAY);
    expect(plan.additions.filter((a) => !a.in_routine)).toHaveLength(1);
  });

  it("still respects the day's 24 sets on a free day", () => {
    // A routine id missing from routines is a free day for the cap, but the day total is 0 so 12 are added.
    const plan = planCatchUp(input({ catalogue: CATALOGUE, behind: wide, planned: [row(WED, "gone")], sessionsPerWeek: 1 }));
    expect(sum(plan, WED)).toBeLessThanOrEqual(MAX_SETS_PER_DAY);
    expect(sum(plan, WED)).toBe(MAX_ADDED_SETS_FREE_DAY);
  });

  it("caps a routine exercise's target plus the added sets at 8", () => {
    expect(MAX_CATCH_UP_SETS_PER_EXERCISE).toBe(8);
    const routines = new Map([["push", routine("Push", ["bench"], 6)]]);
    // Bench is planned at 6: 6 chest sets are covered, 8 more are needed. Bench takes only 2.
    const plan = planCatchUp(input({ catalogue: CATALOGUE, routines, planned: [row(WED, "push")], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 14 }] }));
    const bench = plan.additions.find((a) => a.exercise_id === "bench");
    expect(6 + (bench?.sets ?? 0)).toBeLessThanOrEqual(MAX_CATCH_UP_SETS_PER_EXERCISE);
    expect(bench?.in_routine).toBe(true);
    // The rest goes to another chest exercise on the day (up to the 6 added sets the day takes).
    expect(plan.additions.some((a) => a.exercise_id !== "bench" && a.muscle === "Chest")).toBe(true);
    expect(sum(plan, WED)).toBe(MAX_ADDED_SETS_PER_DAY);
  });

  it("skips a routine exercise that is already at 8 and uses another day", () => {
    const routines = new Map([["push", routine("Push", ["bench"], 8)]]);
    const plan = planCatchUp(input({ catalogue: CATALOGUE, routines, planned: [row(WED, "push"), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 11 }] }));
    expect(plan.additions.find((a) => a.exercise_id === "bench")).toBeUndefined();
    expect(plan.additions.every((a) => a.date === FRI || a.exercise_id !== "bench")).toBe(true);
    expect(plan.unmet).toEqual([]);
  });

  it("historyCounts counts a workout of the last 8 weeks double, and keeps a call with no dates at one", () => {
    const now = new Date("2026-10-14T12:00:00Z");
    const w = (started_at: string | undefined, ...ids: string[]) => ({ started_at, exercises: ids.map((exercise_id) => ({ exercise_id })) });
    const m = historyCounts(
      [w("2026-10-10T09:00:00Z", "a"), w("2026-08-25T09:00:00Z", "a", "b"), w("2026-08-01T09:00:00Z", "b"), w(undefined, "c"), w("2026-12-01T09:00:00Z", "d"), w("not a date", "e")],
      now,
    );
    expect(m.get("a")).toBe(4); // 10 Oct and 25 Aug (50 days ago) both count 2
    expect(m.get("b")).toBe(3); // 25 Aug counts 2, 1 Aug (older than 8 weeks) counts 1
    expect(m.get("c")).toBe(1);
    expect(m.get("d")).toBe(1);
    expect(m.get("e")).toBe(1);
  });

  it("ranks a recently trained exercise above one trained more often long ago", () => {
    const now = new Date("2026-10-14T12:00:00Z");
    const old = (id: string) => ({ started_at: "2025-01-01T09:00:00Z", exercises: [{ exercise_id: id }] });
    const recent = (id: string) => ({ started_at: "2026-10-01T09:00:00Z", exercises: [{ exercise_id: id }] });
    const history = historyCounts([old("bench"), old("bench"), old("bench"), recent("db-fly"), recent("db-fly")], now);
    const plan = planCatchUp(input({ catalogue: CATALOGUE, history, planned: [row(WED, null)], sessionsPerWeek: 1, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions.map((a) => a.exercise_id)).toEqual(["db-fly"]);
  });

  it("avoids the first day when a workout was logged the day before the plan starts", () => {
    const plan = planCatchUp(input({ catalogue: CATALOGUE, logged: new Map([[TUE, ["bench"]]]), planned: [row(WED, null), row(FRI, null)], sessionsPerWeek: 2, behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(plan.additions.map((a) => a.date)).toEqual([FRI]);
  });

  it("avoids the last day when a done session trained the muscle the day after it", () => {
    const MON = "2026-10-19";
    const routines = new Map([["push", routine("Push", ["bench"])], ...BLANK]);
    const planned = [row(SAT, "blank"), row(SUN, null), row(MON, "push", "done")];
    const near = planCatchUp(input({ catalogue: CATALOGUE, routines, planned, sessionsPerWeek: 2, days: [SAT, SUN], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(near.additions.map((a) => a.date)).toEqual([SAT]);
    // Without that done session the free Sunday wins over Saturday's routine day.
    const far = planCatchUp(input({ catalogue: CATALOGUE, routines, planned: planned.slice(0, 2), sessionsPerWeek: 2, days: [SAT, SUN], behind: [{ muscle: "Chest", remaining: 3 }] }));
    expect(far.additions.map((a) => a.date)).toEqual([SUN]);
  });

  describe("secondary muscle credit", () => {
    const press: Exercise = { ...ex("press", "Shoulders"), secondary_groups: ["Triceps"] };
    const cat = [press, ex("dip", "Triceps")];
    const one = { catalogue: cat, planned: [row(WED, null)], sessionsPerWeek: 1 };

    it("counts half a set for a secondary muscle from an addition, as creditSets does", () => {
      const plan = planCatchUp(input({ ...one, behind: [{ muscle: "Shoulders", remaining: 3 }, { muscle: "Triceps", remaining: 3 }] }));
      // Press gives Triceps 1.5, so 1.5 are left: rounded up to 2 sets of dips, not 3.
      expect(plan.additions.map((a) => [a.exercise_id, a.sets])).toEqual([["press", 3], ["dip", 2]]);
      expect(plan.additions[0].also).toEqual([]);
      expect(plan.unmet).toEqual([]);
    });

    it("needs no extra exercise when the half credit already covers the muscle", () => {
      const plan = planCatchUp(input({ ...one, behind: [{ muscle: "Shoulders", remaining: 3 }, { muscle: "Triceps", remaining: 1 }] }));
      expect(plan.additions.map((a) => a.exercise_id)).toEqual(["press"]);
      expect(plan.unmet).toEqual([]);
    });

    it("rounds a half set left over up to a whole unmet set", () => {
      // No exercise has Triceps as a primary muscle, so only the press credit counts: 1.5 left is 2 whole sets.
      const plan = planCatchUp(input({ ...one, catalogue: [press], behind: [{ muscle: "Shoulders", remaining: 3 }, { muscle: "Triceps", remaining: 3 }] }));
      expect(plan.unmet).toEqual([{ muscle: "Triceps", sets: 2 }]);
    });
  });
});

describe("planCatchUp: big lifts first", () => {
  const iso = (id: string, muscle: MuscleGroup, equipment: Equipment = "Dumbbell"): Exercise => ({ ...ex(id, muscle, equipment), mechanic: "isolation" });

  it("lists compound exercises before isolation ones on each day", () => {
    const catalogue = [iso("curl", "Biceps"), ex("row", "Back"), iso("fly", "Chest"), ex("squat", "Quads")];
    // Biceps and Chest come first, but their isolation picks are listed after the compound ones.
    const behind: CatchUpInput["behind"] = [{ muscle: "Biceps", remaining: 2 }, { muscle: "Chest", remaining: 2 }, { muscle: "Back", remaining: 2 }];
    const plan = planCatchUp(input({ catalogue, behind, planned: [row(WED, null)], sessionsPerWeek: 1 }));
    expect(plan.additions.map((a) => a.exercise_id)).toEqual(["row", "curl", "fly"]);
  });

  it("bigFirst keeps the order inside each kind and puts unknown exercises with isolation", () => {
    const kinds = new Map([["a", "isolation"], ["b", "compound"], ["c", null], ["d", "compound"]]);
    const get = (id: string) => (kinds.has(id) ? { mechanic: kinds.get(id)! } : undefined);
    const items = ["a", "b", "x", "c", "d"].map((exercise_id) => ({ exercise_id }));
    expect(bigFirst(items, get).map((i) => i.exercise_id)).toEqual(["b", "d", "a", "x", "c"]);
    expect(items.map((i) => i.exercise_id)).toEqual(["a", "b", "x", "c", "d"]);
  });
});

describe("helpers", () => {
  it("uses the same small muscles as the weekly targets", () => {
    expect(SMALL_MUSCLES).toEqual(AI_SMALL_MUSCLES);
  });

  it("loggedByDay groups this week's logged exercises by local day", () => {
    const now = new Date(2026, 9, 14, 12);
    const at = (day: number, ids: string[], hour = 9) => ({ started_at: new Date(2026, 9, day, hour).toISOString(), exercises: ids.map((exercise_id) => ({ exercise_id })) });
    const out = loggedByDay([at(11, ["old"]), at(13, ["row"]), at(14, ["bench"]), at(14, ["squat"], 18), at(19, ["next"])], 1, now);
    expect(out).toEqual(new Map([[TUE, ["row"]], [WED, ["bench", "squat"]]]));
  });

  it("sessionsThisWeek counts distinct days inside the week", () => {
    const now = new Date(2026, 9, 14, 12);
    const at = (d: number, h = 9) => ({ started_at: new Date(2026, 9, d, h).toISOString() });
    expect(sessionsThisWeek([], 1, now)).toBe(0);
    expect(sessionsThisWeek([at(12), at(12, 18), at(13)], 1, now)).toBe(2);
    expect(sessionsThisWeek([at(11), at(19), at(14)], 1, now)).toBe(1);
    expect(sessionsThisWeek([at(11), at(12)], 0, now)).toBe(2);
  });

  it("historyCounts counts workouts, not repeats inside one workout", () => {
    const m = historyCounts([
      { exercises: [{ exercise_id: "a" }, { exercise_id: "a" }, { exercise_id: "b" }] },
      { exercises: [{ exercise_id: "a" }] },
    ]);
    expect(m.get("a")).toBe(2);
    expect(m.get("b")).toBe(1);
    expect(historyCounts([]).size).toBe(0);
  });

  it("isCatchUpRoutine matches only the names the plan creates", () => {
    expect(isCatchUpRoutine(CATCH_UP_NAME)).toBe(true);
    expect(isCatchUpRoutine("Push + catch up")).toBe(true);
    expect(isCatchUpRoutine("Push")).toBe(false);
    expect(isCatchUpRoutine("Catch up on legs")).toBe(false);
  });

  it("preferredIds puts stars first and drops duplicates", () => {
    expect(preferredIds(["b", "a"], ["a", "c", "c"])).toEqual(["b", "a", "c"]);
    expect(preferredIds([], [])).toEqual([]);
  });
});
