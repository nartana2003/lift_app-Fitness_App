// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { db } from "@/lib/offline/db";
import { PrefGroup, PrefRow, Segmented, Switch } from "@/components/PreferenceControls";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/profile",
  useSearchParams: () => new URLSearchParams(),
}));

import ProfilePage from "@/app/(tabs)/profile/page";

function SegHarness({ onChange }: { onChange?: (v: string) => void }) {
  const [v, setV] = useState("a");
  return (
    <Segmented
      label="Pick"
      value={v}
      options={[
        { value: "a", label: "A" },
        { value: "b", label: "B", ariaLabel: "Bee" },
        { value: "c", label: "C" },
      ]}
      onChange={(x) => {
        setV(x);
        onChange?.(x);
      }}
    />
  );
}

describe("Segmented", () => {
  it("marks the selected radio and selects on click", () => {
    const onChange = vi.fn();
    render(<SegHarness onChange={onChange} />);
    const group = screen.getByRole("radiogroup", { name: "Pick" });
    expect(within(group).getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByRole("radio", { name: "A" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Bee" }));
    expect(onChange).toHaveBeenCalledWith("b");
    expect(screen.getByRole("radio", { name: "Bee" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "A" })).toHaveAttribute("aria-checked", "false");
  });

  it("arrow keys move the selection and wrap around", () => {
    render(<SegHarness />);
    fireEvent.keyDown(screen.getByRole("radio", { name: "A" }), { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Bee" })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Bee" }), { key: "ArrowDown" });
    expect(screen.getByRole("radio", { name: "C" })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radio", { name: "C" }), { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "A" })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radio", { name: "A" }), { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "C" })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radio", { name: "C" }), { key: "ArrowUp" });
    expect(screen.getByRole("radio", { name: "Bee" })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Bee" }), { key: "Tab" });
    expect(screen.getByRole("radio", { name: "Bee" })).toHaveAttribute("aria-checked", "true");
  });

  it("only the selected radio is in the tab order", () => {
    render(<SegHarness />);
    expect(screen.getByRole("radio", { name: "A" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "C" })).toHaveAttribute("tabindex", "-1");
  });
});

describe("Switch", () => {
  it("exposes aria-checked and toggles on click", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Switch label="Thing" checked={false} onChange={onChange} />);
    const sw = screen.getByRole("switch", { name: "Thing" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveClass("bg-border");
    expect(sw.firstElementChild).toHaveClass("bg-muted");
    expect(sw.firstElementChild).not.toHaveClass("bg-white");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith(true);
    rerender(<Switch label="Thing" checked onChange={onChange} />);
    expect(screen.getByRole("switch", { name: "Thing" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Thing" })).toHaveClass("bg-accent");
    expect(screen.getByRole("switch", { name: "Thing" }).firstElementChild).toHaveClass("bg-accent-ink");
    fireEvent.click(screen.getByRole("switch", { name: "Thing" }));
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it("is a native button so Space and Enter toggle it", () => {
    render(<Switch label="Thing" checked={false} onChange={() => {}} />);
    expect(screen.getByRole("switch").tagName).toBe("BUTTON");
  });
});

describe("PrefGroup and PrefRow", () => {
  it("render the group label, row label and hint", () => {
    render(
      <PrefGroup label="General">
        <PrefRow label="Row" hint="Sub">
          <span>ctl</span>
        </PrefRow>
      </PrefGroup>,
    );
    expect(screen.getByText("General")).toBeInTheDocument();
    expect(screen.getByText("Row")).toBeInTheDocument();
    expect(screen.getByText("Sub")).toBeInTheDocument();
  });
});

describe("Profile Preferences persist", () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  });

  async function open() {
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Preferences/ }));
  }

  it("shows both groups with their six settings", async () => {
    await open();
    expect(screen.getByText("General")).toBeInTheDocument();
    expect(screen.getByText("Workout")).toBeInTheDocument();
    for (const n of ["Weight unit", "Week starts on", "Theme"]) expect(screen.getByRole("radiogroup", { name: n })).toBeInTheDocument();
    for (const n of ["Workout suggestions", "Rate effort after each set"]) expect(screen.getByRole("switch", { name: n })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("unit and week start are saved", async () => {
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "Pounds (lb)" }));
    fireEvent.click(screen.getByRole("radio", { name: "Sunday" }));
    await waitFor(async () => {
      const s = (await db.meta.get("settings"))?.value as { unit: string; weekStart: number };
      expect(s.unit).toBe("lb");
      expect(s.weekStart).toBe(0);
    });
    // The radios follow the saved settings through a live query, which can re-render a tick after the write.
    await waitFor(() => expect(screen.getByRole("radio", { name: "Pounds (lb)" })).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByRole("radio", { name: "Sunday" })).toHaveAttribute("aria-checked", "true");
  });

  it("both switches are saved; suggestions default to on and effort rating to off", async () => {
    await open();
    const sugg = screen.getByRole("switch", { name: "Workout suggestions" });
    const rir = screen.getByRole("switch", { name: "Rate effort after each set" });
    expect(sugg).toHaveAttribute("aria-checked", "true");
    expect(rir).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sugg);
    fireEvent.click(rir);
    await waitFor(async () => {
      const s = (await db.meta.get("settings"))?.value as { suggestions: boolean; rirPrompt: boolean };
      expect(s.suggestions).toBe(false);
      expect(s.rirPrompt).toBe(true);
    });
    await waitFor(() => expect(screen.getByRole("switch", { name: "Rate effort after each set" })).toHaveAttribute("aria-checked", "true"));
  });
});
