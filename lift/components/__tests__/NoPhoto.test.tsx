// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { ExerciseBrowser } from "@/components/ExerciseBrowser";
import { ExerciseDemo } from "@/components/ExerciseDemo";
import { NoPhoto } from "@/components/NoPhoto";
import type { Exercise } from "@/lib/exercises";

afterEach(cleanup);

const tile = (name = "Squat") => screen.getByRole("img", { name: `No photo of ${name}` });
const fills = (root: Element) => [...root.querySelectorAll("polygon")].map((p) => (p as SVGElement).style.fill);

describe("NoPhoto", () => {
  it("draws the muscle figure on a surface-2 tile, with no text", () => {
    render(<NoPhoto name="Squat" muscle="Quads" className="size-full" />);
    expect(tile()).toHaveClass("bg-surface-2", "size-full");
    expect(tile()).toHaveTextContent("");
    expect(tile().querySelector("svg")).not.toBeNull();
    expect(tile().firstElementChild).toHaveClass("h-[90%]");
  });

  it("colours the figure with theme tokens, so it follows the dark theme", () => {
    render(<NoPhoto name="Squat" muscle="Quads" className="size-full" />);
    expect(new Set(fills(tile()))).toEqual(new Set(["var(--body)", "var(--accent)"]));
  });

  it.each([undefined, "", "Nonsense"])("keeps a plain tile for muscle %s", (muscle) => {
    render(<NoPhoto name="Squat" muscle={muscle} className="size-full" />);
    expect(tile()).toHaveClass("bg-surface-2");
    expect(tile()).toBeEmptyDOMElement();
  });
});

describe("ExerciseDemo without photos", () => {
  it("shows the figure in the 4:3 box and in the small tile", () => {
    const { rerender } = render(<ExerciseDemo urls={[]} alt="Squat" muscle="Quads" />);
    expect(tile()).toHaveClass("aspect-[4/3]", "rounded-xl");
    expect(tile().querySelector("svg")).not.toBeNull();
    rerender(<ExerciseDemo urls={[]} alt="Squat" muscle="Quads" small />);
    expect(tile()).toHaveClass("size-14", "shrink-0", "rounded-xl");
    expect(tile().querySelector("svg")).not.toBeNull();
  });
});

describe("ExerciseBrowser cards without photos", () => {
  const ex = (name: string, over: Partial<Exercise> = {}): Exercise => ({
    id: name, name, muscle_groups: ["Glutes", "Quads"], secondary_groups: [], equipment: "Barbell", category: "strength",
    mechanic: null, force: null, level: "beginner", instructions: [], image_urls: [], tiktok_url: "", ...over,
  });

  it("shows the figure for the first muscle, a plain tile with no muscle, and the photo when there is one", () => {
    render(
      <ExerciseBrowser
        exercises={[ex("Thrust"), ex("Mystery", { muscle_groups: [] }), ex("Bench", { image_urls: ["https://img.test/b.jpg"] })]}
        onMuscle={() => {}}
      />,
    );
    const card = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("li")!;
    expect(within(card("Thrust")).getByRole("img", { name: "No photo of Thrust" }).querySelector("svg")).not.toBeNull();
    expect(within(card("Mystery")).getByRole("img", { name: "No photo of Mystery" })).toBeEmptyDOMElement();
    expect(within(card("Bench")).getByRole("img", { name: "Bench demonstration" })).toBeInTheDocument();
    expect(within(card("Bench")).queryByRole("img", { name: /No photo/ })).toBeNull();
  });
});
