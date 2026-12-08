// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MuscleCharts } from "@/components/MuscleCharts";
import type { MuscleTotal } from "@/lib/muscleSplit";

const T: MuscleTotal[] = [
  { muscle: "Chest", primary: true, sets: 3, volume: 1800, exercises: ["Bench Press"] },
  { muscle: "Triceps", primary: true, sets: 4, volume: 1500, exercises: ["Bench Press", "Pushdown"] },
  { muscle: "Shoulders", primary: false, sets: 1.5, volume: 900, exercises: ["Bench Press"] },
  { muscle: "Abs/Core", primary: true, sets: 1, volume: 0, exercises: ["Crunch"] },
];

function setup(totals = T, unit: "kg" | "lb" = "kg") {
  return render(<MuscleCharts totals={totals} totalSets={8} totalVolume={3300} unit={unit} />);
}

const rowOf = (name: string) => screen.getAllByText(name, { selector: "p" })[0].closest("li")!;
const point = (name: RegExp) => screen.getByRole("button", { name });

describe("MuscleCharts: muscle split", () => {
  it("renders nothing when no muscle was worked", () => {
    const { container } = setup([]);
    expect(container.innerHTML).toBe("");
  });

  it("lists primary muscles by volume with kg, Bodyweight and sets, one bar per row and a Volume legend", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Muscle split" })).toBeTruthy();
    const list = screen.getByRole("list", { name: "Primary muscles" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("p")!.textContent)).toEqual(["Chest", "Triceps", "Abs/Core"]);
    expect(within(rows[0]).getByText("1,800kg")).toBeTruthy();
    expect(within(rows[0]).getByText("3 sets")).toBeTruthy();
    expect(within(rows[2]).getByText("Bodyweight")).toBeTruthy();
    expect(within(rows[2]).getByText("1 set")).toBeTruthy();
    // One black volume bar per muscle, relative to the largest, no track and no sets bar.
    const vol = rows[0].querySelector("[data-bar]") as HTMLElement;
    expect(rows[0].querySelectorAll("[data-bar]")).toHaveLength(1);
    expect(vol.className).toContain("bg-accent");
    expect(vol.className).toContain("h-2");
    expect(vol.style.width).toBe("100%");
    expect((rows[1].querySelector("[data-bar]") as HTMLElement).style.width).toBe("83%");
    expect(vol.parentElement!.className).toContain("bg-surface-2");
    expect(within(rows[0]).getByText("1,800kg").className).toContain("font-bold");
    // Bodyweight muscle: no bar, "Bodyweight" under the name, only the sets on the right.
    expect(rows[2].querySelector("[data-bar]")).toBeNull();
    expect(within(rows[2]).getByText("Bodyweight").className).toContain("text-muted");
    expect(within(rows[2]).getByText("1 set").className).toContain("font-semibold");
    expect(within(rows[2]).getAllByText("Bodyweight")).toHaveLength(1);
    expect(screen.queryByText("No weight lifted")).toBeNull();
    // Every row has the same fixed-width right column, so a bar never shrinks.
    for (const r of rows) expect(r.className).toContain("grid-cols-[22px_minmax(0,1fr)_74px]");
    expect(screen.getByText("Volume", { selector: "span" })).toBeTruthy();
    expect(screen.queryByText("Sets", { selector: "span" })).toBeNull();
    // The body image is the existing muscle figure.
    expect(rows[0].querySelector("svg")).not.toBeNull();
  });

  it("shows secondary muscles in an open Collapsible that can be closed", () => {
    setup();
    const toggle = screen.getByRole("button", { name: "Secondary muscles" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // Same small caps label style as the Primary header, with a top border and aria-controls.
    expect(screen.getByText("Secondary muscles", { selector: "span" }).className).toBe(screen.getByText("Primary muscles", { selector: "span" }).className);
    expect(toggle.parentElement!.className).toContain("border-t");
    expect(toggle.getAttribute("aria-controls")).toBe(screen.getByRole("list", { name: "Secondary muscles" }).id);
    const list = screen.getByRole("list", { name: "Secondary muscles" });
    expect(within(list).getByText("1.5 sets")).toBeTruthy();
    expect(within(list).getByText("900kg")).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.hasAttribute("aria-controls")).toBe(false);
    expect(screen.queryByRole("list", { name: "Secondary muscles" })).toBeNull();
  });

  it("keeps the bar track visible on a selected row", () => {
    setup();
    const row = () => screen.getByRole("list", { name: "Primary muscles" }).querySelectorAll("li")[0] as HTMLElement;
    expect(row().querySelector("[data-track]")!.className).toContain("bg-surface-2");
    fireEvent.click(screen.getByRole("button", { name: /^Chest:/ }));
    expect(row().className).toContain("bg-surface-2");
    const track = row().querySelector("[data-track]")!.className;
    expect(track).not.toContain("bg-surface-2");
    expect(track).toContain("bg-border");
  });

  it("has no secondary section when every muscle is primary", () => {
    setup(T.filter((t) => t.primary));
    expect(screen.queryByRole("button", { name: "Secondary muscles" })).toBeNull();
  });

  it("a tiny volume still shows a 2% bar instead of a 0% one; a normal one is not raised", () => {
    setup([
      { muscle: "Chest", primary: true, sets: 3, volume: 10000, exercises: ["Bench Press"] },
      { muscle: "Biceps", primary: true, sets: 1, volume: 20, exercises: ["Curl"] },
      { muscle: "Triceps", primary: true, sets: 1, volume: 300, exercises: ["Pushdown"] },
    ]);
    const width = (name: string) => (rowOf(name).querySelector("[data-bar]") as HTMLElement).style.width;
    // 20 / 10000 rounds to 0%: kept visible at the minimum.
    expect(width("Biceps")).toBe("2%");
    expect(width("Triceps")).toBe("3%");
    expect(width("Chest")).toBe("100%");
  });

  it("shows volume in pounds when the unit is lb", () => {
    setup(T, "lb");
    expect(within(rowOf("Chest")).getByText("3,968lb")).toBeTruthy();
  });
});

describe("MuscleCharts: muscle overview", () => {
  it("has one point button per muscle, plotting sets by default", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Muscle overview" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Muscle overview chart" })).toBeTruthy();
    expect(point(/^Chest: 3 sets$/)).toBeTruthy();
    expect(point(/^Shoulders: 1.5 sets$/)).toBeTruthy();
    expect(point(/^Abs\/Core: 1 set$/).getAttribute("tabindex")).toBe("0");
    // Four axes, so the rings are polygons; the ring labels count sets up to the most.
    const svg = screen.getByRole("group", { name: "Muscle overview chart" });
    expect(svg.querySelectorAll("polygon")).toHaveLength(4);
    expect(within(svg).getByText("4")).toBeTruthy();
    // A long name is shortened on the chart.
    expect(within(svg).getByText("Abs")).toBeTruthy();
    expect(screen.queryByText("Tap a point to see that muscle.")).toBeNull();
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("selecting a point shows its details and highlights its bar row; selecting again clears it", () => {
    setup();
    const p = point(/^Triceps:/);
    fireEvent.click(p);
    expect(p.getAttribute("aria-pressed")).toBe("true");
    const detail = screen.getByRole("heading", { name: /Triceps/, level: 3 }).parentElement!;
    expect(within(detail).getByText("Primary")).toBeTruthy();
    expect(within(detail).getByText("4")).toBeTruthy();
    expect(within(detail).getByText("1,500kg")).toBeTruthy();
    expect(within(detail).getByText("Bench Press, Pushdown")).toBeTruthy();
    expect(rowOf("Triceps").dataset.selected).toBe("true");
    expect(rowOf("Triceps").className).toContain("border-accent");
    expect(rowOf("Chest").dataset.selected).toBeUndefined();
    fireEvent.click(point(/^Triceps:/));
    expect(point(/^Triceps:/).getAttribute("aria-pressed")).toBe("false");
    expect(rowOf("Triceps").dataset.selected).toBeUndefined();
    expect(screen.queryByText("Tap a point to see that muscle.")).toBeNull();
    expect(screen.queryByRole("heading", { name: /Triceps/, level: 3 })).toBeNull();
  });

  it("all points are filled black with a page-coloured stroke; the selected one is bigger with a ring", () => {
    setup();
    const dot = (name: RegExp) => point(name).querySelector("circle:last-child")!;
    expect(dot(/^Chest:/).getAttribute("class")).toContain("fill-accent");
    expect(dot(/^Chest:/).getAttribute("class")).toContain("stroke-bg");
    expect(dot(/^Chest:/).getAttribute("r")).toBe("5.5");
    expect(point(/^Chest:/).querySelector("[data-ring]")).toBeNull();
    fireEvent.click(point(/^Chest:/));
    expect(dot(/^Chest:/).getAttribute("r")).toBe("7");
    expect(point(/^Chest:/).querySelector("[data-ring]")!.getAttribute("r")).toBe("12");
    expect(point(/^Chest:/).querySelector("[data-ring]")!.getAttribute("class")).toContain("fill-none");
  });

  it("a secondary muscle says Secondary; a bodyweight muscle says Bodyweight", () => {
    setup();
    fireEvent.click(point(/^Shoulders:/));
    expect(screen.getByText("Secondary")).toBeTruthy();
    fireEvent.click(point(/^Abs\/Core:/));
    const detail = screen.getByRole("heading", { name: /Abs\/Core/, level: 3 }).parentElement!;
    expect(within(detail).getByText("Bodyweight")).toBeTruthy();
    expect(within(detail).getByText("set")).toBeTruthy();
  });

  it("selects with Enter and Space, and ignores other keys", () => {
    setup();
    const p = point(/^Chest:/);
    fireEvent.keyDown(p, { key: "Enter" });
    expect(p.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(point(/^Chest:/), { key: " " });
    expect(point(/^Chest:/).getAttribute("aria-pressed")).toBe("false");
    fireEvent.keyDown(point(/^Chest:/), { key: "a" });
    expect(point(/^Chest:/).getAttribute("aria-pressed")).toBe("false");
  });

  it("tapping a name on the chart selects that muscle", () => {
    setup();
    const svg = screen.getByRole("group", { name: "Muscle overview chart" });
    fireEvent.click(within(svg).getByText("Shoulders"));
    expect(point(/^Shoulders:/).getAttribute("aria-pressed")).toBe("true");
  });

  it("the Total sets and Total volume tiles switch what is plotted", () => {
    setup();
    const sets = screen.getByRole("button", { name: /Total sets/ });
    const vol = screen.getByRole("button", { name: /Total volume/ });
    expect(sets.textContent).toBe("Total sets8");
    expect(vol.textContent).toBe("Total volume3,300kg");
    expect(sets.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(vol);
    expect(vol.getAttribute("aria-pressed")).toBe("true");
    expect(sets.getAttribute("aria-pressed")).toBe("false");
    expect(point(/^Chest: 1,800kg$/)).toBeTruthy();
    expect(point(/^Abs\/Core: Bodyweight$/)).toBeTruthy();
    // Ring labels are compact volume: the top ring is the largest, 1,800 kg.
    expect(within(screen.getByRole("group", { name: "Muscle overview chart" })).getByText("1.8k")).toBeTruthy();
    fireEvent.click(sets);
    expect(point(/^Chest: 3 sets$/)).toBeTruthy();
  });

  it("the info button shows and hides a short help line", () => {
    setup();
    const info = screen.getByRole("button", { name: "About this chart" });
    expect(info.className).toContain("size-11");
    expect(screen.queryByText(/Each point is how much work/)).toBeNull();
    fireEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Each point is how much work/)).toBeTruthy();
    fireEvent.click(info);
    expect(screen.queryByText(/Each point is how much work/)).toBeNull();
  });

  it("with fewer than three muscles the rings are circles, and an all-zero chart still draws", () => {
    setup([{ muscle: "Abs/Core", primary: true, sets: 2, volume: 0, exercises: ["Crunch"] }]);
    const svg = screen.getByRole("group", { name: "Muscle overview chart" });
    expect(svg.querySelectorAll("circle[r='100']")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Total volume/ }));
    expect(point(/^Abs\/Core: Bodyweight$/)).toBeTruthy();
  });

  it("a muscle without a body figure still gets a row", () => {
    setup([{ muscle: "Cardio", primary: true, sets: 1, volume: 0, exercises: ["Run"] }]);
    expect(within(rowOf("Cardio")).getByText("Bodyweight")).toBeTruthy();
  });
});
