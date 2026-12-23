// @vitest-environment jsdom
// LINK-02: routines on Home grouped under their split day, Unassigned last.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db, type RoutineExerciseRow, type RoutineRow } from "@/lib/offline/db";
import { CARDIO_IDS } from "@/lib/cardio";
import { MUSCLE_GROUPS } from "@/lib/muscles";
import { saveSplit, type Split } from "@/lib/splits";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import { groupRoutinesBySplit, RoutineList, startRoutine } from "@/components/routines/RoutineList";
import { getActive, startWorkout } from "@/lib/workout";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

const CATALOGUE = [
  {
    id: "pushup",
    name: "Push-Up",
    muscle_groups: ["Chest"],
    secondary_groups: [],
    equipment: "Bodyweight",
    category: "strength",
    mechanic: null,
    force: null,
    level: "beginner",
    instructions: [],
    image_urls: [],
    tiktok_url: "",
  },
];

function routine(id: string, name: string, created_at: string, over: Partial<RoutineRow> = {}): RoutineRow {
  return {
    id,
    name,
    day_label: null,
    source: "manual",
    kind: "routine",
    source_url: null,
    platform: null,
    thumbnail_url: null,
    creator: null,
    notes: null,
    created_at,
    ...over,
  };
}
const rex = (routineId: string): RoutineExerciseRow => ({
  id: `${routineId}-pushup`,
  routine_id: routineId,
  exercise_id: "pushup",
  position: 0,
  target_sets: 3,
  target_reps: "10",
});

const SPLIT: Split = {
  name: "PPL",
  days: [
    { id: "push", name: "Push", muscles: ["Chest"] },
    { id: "pull", name: "Pull", muscles: ["Back"] },
    { id: "legs", name: "Legs", muscles: ["Quads"] },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("/exercises.json")) return json(CATALOGUE);
      return json({ unavailable: true }, 503);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function seed(rows: RoutineRow[]) {
  await db.routines.bulkPut(rows);
  await db.routine_exercises.bulkPut(rows.map((r) => rex(r.id)));
}

describe("groupRoutinesBySplit", () => {
  const rs = [
    routine("a", "Legs A", "2026-01-03", { split_day_id: "legs" }),
    routine("b", "Push A", "2026-01-02", { split_day_id: "push" }),
    routine("c", "Loose", "2026-01-01"),
    routine("d", "Orphan", "2026-01-04", { split_day_id: "removed" }),
    routine("e", "Push B", "2026-01-05", { split_day_id: "push" }),
  ];

  it("groups in split order, skips empty days, keeps input order, Unassigned last", () => {
    const g = groupRoutinesBySplit(rs, SPLIT)!;
    expect(g.map((x) => [x.title, x.routines.map((r) => r.id)])).toEqual([
      ["Push", ["b", "e"]],
      ["Legs", ["a"]],
      ["Unassigned", ["c", "d"]],
    ]);
  });

  it("is null when nothing is linked to a current day (list shown as before)", () => {
    expect(groupRoutinesBySplit(rs, { days: [] })).toBeNull();
    expect(groupRoutinesBySplit([rs[2], rs[3]], SPLIT)).toBeNull();
  });

  it("includes linked mini routines under their day", () => {
    const g = groupRoutinesBySplit([routine("m", "Mini", "2026-01-01", { kind: "mini", split_day_id: "pull" })], SPLIT)!;
    expect(g.map((x) => x.title)).toEqual(["Pull"]);
  });
});

describe("RoutineList menu and filters", () => {
  it("shows every muscle group chip, like the Exercises tab", async () => {
    await seed([routine("r1", "Push day", "2026-01-01")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    const chips = within(screen.getByRole("group", { name: "Filter by muscle" })).getAllByRole("button");
    expect(chips).toHaveLength(MUSCLE_GROUPS.length + 2); // plus Favorites and Cardio
  });

  it("Cardio chip keeps only routines with a cardio exercise", async () => {
    await seed([
      { ...routine("r1", "Push day", "2026-01-01") },
      routine("r2", "Run day", "2026-01-02"),
    ]);
    await db.routine_exercises.put({ ...rex("r2"), exercise_id: CARDIO_IDS[0], target_sets: 1, target_reps: "20 min" });
    render(<RoutineList />);
    await screen.findByText("Push day");
    const muscles = screen.getByRole("group", { name: "Filter by muscle" });
    fireEvent.click(within(muscles).getByRole("button", { name: "Cardio" }));
    expect(screen.queryByText("Push day")).toBeNull();
    expect(screen.getByText("Run day")).toBeTruthy();
    fireEvent.click(within(muscles).getByRole("button", { name: "Cardio" }));
    expect(screen.getByText("Push day")).toBeTruthy();
  });

  it("bookmarks a routine and the Favorites chip shows only bookmarked routines", async () => {
    await seed([routine("r1", "Push day", "2026-01-01"), routine("r2", "Leg day", "2026-01-02")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    fireEvent.click(screen.getByRole("button", { name: "Add Push day to favorites" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove Push day from favorites" })).toHaveAttribute("aria-pressed", "true"));
    const muscles = screen.getByRole("group", { name: "Filter by muscle" });
    fireEvent.click(within(muscles).getByRole("button", { name: "Favorites" }));
    await waitFor(() => expect(screen.queryByText("Leg day")).not.toBeInTheDocument());
    expect(screen.getByText("Push day")).toBeInTheDocument();
    fireEvent.click(within(muscles).getByRole("button", { name: "Favorites" }));
    expect(await screen.findByText("Leg day")).toBeInTheDocument();
  });

  it("Favorites with nothing bookmarked offers Clear filters", async () => {
    await seed([routine("r1", "Push day", "2026-01-01")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    fireEvent.click(within(screen.getByRole("group", { name: "Filter by muscle" })).getByRole("button", { name: "Favorites" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("Push day")).toBeInTheDocument();
  });

  it("deletes a routine from the three dots menu after confirming", async () => {
    await seed([routine("r1", "Push day", "2026-01-01"), routine("r2", "Leg day", "2026-01-02")]);
    render(
      <>
        <RoutineList />
        <ConfirmDialogHost />
      </>,
    );
    await screen.findByText("Push day");
    fireEvent.click(screen.getByRole("button", { name: "Options for Push day" }));
    expect(screen.getByRole("link", { name: "Edit routine" })).toHaveAttribute("href", "/routines/r1");
    fireEvent.click(screen.getByRole("button", { name: "Delete routine" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete this routine?" });
    expect(dialog).toHaveAccessibleDescription("Your logged workouts aren't affected.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("Push day")).not.toBeInTheDocument(), { timeout: 8000 });
    expect(screen.getByText("Leg day")).toBeInTheDocument();
    expect((await db.routines.toArray()).map((r) => r.id)).toEqual(["r2"]);
  });

  it("keeps the routine when delete is declined", async () => {
    await seed([routine("r1", "Push day", "2026-01-01")]);
    render(
      <>
        <RoutineList />
        <ConfirmDialogHost />
      </>,
    );
    await screen.findByText("Push day");
    fireEvent.click(screen.getByRole("button", { name: "Options for Push day" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete routine" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(await db.routines.count()).toBe(1);
    expect(screen.getByRole("button", { name: "Options for Push day" })).toBeInTheDocument();
  });

  it("duplicates a routine from the three dots menu and closes the sheet", async () => {
    await seed([routine("r1", "Push day", "2026-01-01")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    fireEvent.click(screen.getByRole("button", { name: "Options for Push day" }));
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Push day options" })).toBeNull());
    await screen.findByText("Push day (copy)");
    expect(await db.routines.count()).toBe(2);
    expect(await db.routine_exercises.where("routine_id").equals("r1").count()).toBe(1);
  });
});

describe("startRoutine", () => {
  const PUSH = { id: "r1", name: "Push day", exercises: [{ exercise_id: "pushup", target_sets: 3, target_reps: "8-12" }] } as Parameters<typeof startRoutine>[0];

  it("starts at once when no workout is in progress", async () => {
    render(<ConfirmDialogHost />);
    expect(await startRoutine(PUSH)).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect((await getActive())?.routine_id).toBe("r1");
  });

  it("asks before discarding a workout in progress: Keep leaves it, Discard replaces it", async () => {
    render(<ConfirmDialogHost />);
    await startWorkout({ name: "Legs" });
    let answer = startRoutine(PUSH);
    let dialog = await screen.findByRole("alertdialog", { name: "Discard your workout in progress?" });
    expect(dialog).toHaveAccessibleDescription("You already have a workout in progress. Starting this routine discards it.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await answer).toBe(false);
    expect((await getActive())?.name).toBe("Legs");

    answer = startRoutine(PUSH);
    dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Discard" })).toHaveClass("text-bad");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    expect(await answer).toBe(true);
    expect((await getActive())?.routine_id).toBe("r1");
  });
});

describe("RoutineList grouping", () => {
  it("with no split looks exactly as before: one list, no day headings", async () => {
    await seed([routine("r1", "Push day", "2026-01-01"), routine("r2", "Leg day", "2026-01-02")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    expect(screen.getByText("Leg day")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 3 })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Unassigned" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("list")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "New routine" })).not.toBeInTheDocument();
    expect(screen.queryByText("Generate 3-day plan")).not.toBeInTheDocument();
    expect(screen.queryByText("Save from link")).not.toBeInTheDocument();
  });

  it("with a split but no links stays ungrouped", async () => {
    await saveSplit(SPLIT);
    await seed([routine("r1", "Push day", "2026-01-01")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("heading", { level: 3 })).not.toBeInTheDocument();
  });

  it("groups routines under their split day headings with Unassigned last", async () => {
    await saveSplit(SPLIT);
    await seed([
      routine("r1", "Push A", "2026-01-01", { split_day_id: "push" }),
      routine("r2", "Legs A", "2026-01-02", { split_day_id: "legs" }),
      routine("r3", "Loose", "2026-01-03"),
    ]);
    render(<RoutineList />);
    await waitFor(() =>
      expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Push", "Legs", "Unassigned"]),
    );
    expect(within(screen.getByRole("group", { name: "Push" })).getByText("Push A")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Legs" })).getByText("Legs A")).toBeInTheDocument();
    const rest = screen.getByRole("group", { name: "Unassigned" });
    expect(within(rest).getByText("Loose")).toBeInTheDocument();
    // Each card keeps its Start and Edit controls.
    expect(screen.getAllByRole("button", { name: "Start" })).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /^Options for / })).toHaveLength(3);
    // No heading for a day with no routines.
    expect(screen.queryByRole("group", { name: "Pull" })).not.toBeInTheDocument();
  });
});

describe("RoutineList search and layout", () => {
  it("stacks routines in one vertical list, not a horizontal scroller", async () => {
    await seed([routine("r1", "Push day", "2026-01-01"), routine("r2", "Leg day", "2026-01-02")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    // Muscles render as capsules (rounded pills), not as comma-separated text.
    expect(screen.getAllByText("Chest").some((el) => el.className.includes("rounded-full"))).toBe(true);
    const list = screen.getByRole("list");
    expect(list.className).toContain("space-y-3");
    expect(list.className).not.toContain("overflow-x-auto");
  });

  it("filters by name, ignoring case and spaces around the query", async () => {
    await seed([routine("r1", "Push day", "2026-01-01"), routine("r2", "Leg day", "2026-01-02")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search routines" }), { target: { value: "  LEG " } });
    expect(screen.getByText("Leg day")).toBeInTheDocument();
    expect(screen.queryByText("Push day")).not.toBeInTheDocument();
  });

  it("shows a message with Clear filters when nothing matches, and clearing restores the list", async () => {
    await seed([routine("r1", "Push day", "2026-01-01")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    const box = screen.getByRole("searchbox", { name: "Search routines" });
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(screen.getByText("No routines match these filters.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Push day")).toBeInTheDocument();
    expect(box).toHaveValue("");
  });

  it("muscle filter uses muscle visuals and combines with search", async () => {
    await seed([routine("r1", "Push day", "2026-01-01"), routine("r2", "Push extra", "2026-01-02")]);
    render(<RoutineList />);
    await screen.findByText("Push day");
    const chest = await screen.findByRole("button", { name: /Chest/ });
    expect(chest.querySelector("svg, img")).not.toBeNull();
    fireEvent.click(chest);
    expect(chest).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search routines" }), { target: { value: "extra" } });
    expect(screen.getByText("Push extra")).toBeInTheDocument();
    expect(screen.queryByText("Push day")).not.toBeInTheDocument();
    fireEvent.click(chest);
    expect(chest).toHaveAttribute("aria-pressed", "false");
  });
});

describe("catch-up copies", () => {
  it("are not listed under routines", async () => {
    await seed([routine("a", "Push", "2026-01-01"), routine("b", "Push + catch up", "2026-01-02", { source: "ai" }), routine("c", "Catch up", "2026-01-03", { source: "ai" })]);
    render(<RoutineList />);
    await waitFor(() => expect(screen.getByText("Push")).toBeInTheDocument());
    expect(screen.queryByText("Push + catch up")).not.toBeInTheDocument();
    expect(screen.queryByText("Catch up")).not.toBeInTheDocument();
  });
});
