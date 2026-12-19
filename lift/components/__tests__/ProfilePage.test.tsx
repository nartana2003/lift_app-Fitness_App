// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { resetFeedbackList } from "@/lib/feedback/listCache";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/profile",
  useSearchParams: () => new URLSearchParams(),
}));

import ProfilePage from "@/app/(tabs)/profile/page";

// Issue 41: the Profile tab must not show placeholders and then swap them for
// the saved values; it shows a skeleton, then everything at once.

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetFeedbackList();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
});

afterEach(() => vi.unstubAllGlobals());

async function seedSaved() {
  await db.meta.bulkPut([
    { key: "profile", value: { name: "Sam Lifter", email: "sam@example.com", phone: "", gender: "", birth_date: "" } },
    { key: "avatar", value: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" },
    { key: "settings", value: { unit: "lb" } },
    { key: "default_rest_sec", value: 120 },
  ]);
  await db.measurements.bulkPut([
    { id: "h1", type: "height", value: 180, date: "2026-11-01" },
    { id: "w1", type: "body_weight", value: 80, date: "2026-11-01" },
  ]);
}

describe("Profile page loading", () => {
  it("first render is a skeleton: no initial, no default name, no sections", () => {
    render(<ProfilePage />);
    expect(screen.getByTestId("profile-skeleton")).toBeInTheDocument();
    expect(screen.queryByText("Add your name")).toBeNull();
    expect(screen.queryByText("L")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Preferences/ })).toBeNull();
  });

  it("then shows the saved name, photo, stats and settings together", async () => {
    await seedSaved();
    render(<ProfilePage />);
    expect(await screen.findByText("Sam Lifter")).toBeInTheDocument();
    // Same render as the name: nothing still on its default.
    expect(screen.getByAltText("Profile picture")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Body/ })).toHaveTextContent("5 ft 10.9 in · 176.4 lb · BMI 24.7");
    expect(screen.getByRole("button", { name: /^Preferences/ })).toHaveTextContent("lb · Week starts Monday · Rest 2:00");
    expect(screen.getByText("sam@example.com")).toBeInTheDocument();
    expect(screen.queryByTestId("profile-skeleton")).toBeNull();
  });

  it("has no Personal information section: Edit, the photo and the name open Edit profile", async () => {
    await seedSaved();
    render(<ProfilePage />);
    const edit = await screen.findByRole("link", { name: "Edit profile" });
    expect(edit).toHaveAttribute("href", "/profile/edit");
    expect(edit).toHaveTextContent("Edit");
    expect(screen.queryByRole("button", { name: /^Personal information/ })).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryByLabelText("Mobile phone")).toBeNull();
    const photoLink = (await screen.findByAltText("Profile picture")).closest("a");
    expect(photoLink).toHaveAttribute("href", "/profile/edit");
    // Edit is the one link screen readers get; the photo is only a bigger tap target.
    expect(photoLink).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByRole("link", { name: /edit/i })).toHaveLength(1);
    expect(screen.getByText("Sam Lifter").closest("a")).toHaveAttribute("href", "/profile/edit");
    // The camera badge still changes the photo from here, and Remove photo stays.
    expect(screen.getByLabelText("Change profile picture")).toHaveAttribute("type", "file");
    expect(screen.getByRole("button", { name: "Remove photo" })).toBeInTheDocument();
  });

  it("has no Weight, Height or BMI tiles at the top; Body holds them", async () => {
    await seedSaved();
    const { container } = render(<ProfilePage />);
    await screen.findByText("Sam Lifter");
    expect(container.querySelector(".grid-cols-3")).toBeNull();
    expect(screen.getByRole("button", { name: /^Body/ })).toHaveTextContent("5 ft 10.9 in");
    expect(screen.queryByText("Age")).toBeNull();
  });

  it("with no height or weight Body shows a dash for BMI, no bar, and the plain subtitle", async () => {
    render(<ProfilePage />);
    const body = await screen.findByRole("button", { name: /^Body/ });
    expect(body).toHaveTextContent("Height and weight");
    fireEvent.click(body);
    expect(screen.getByTestId("bmi-block")).toHaveTextContent("BMI—");
    expect(screen.queryByTestId("bmi-bar")).toBeNull();
  });

  it("a fresh device shows Add your name and the L initial once loaded", async () => {
    render(<ProfilePage />);
    expect(await screen.findByText("Add your name")).toBeInTheDocument();
    expect(screen.getByText("L")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Preferences/ })).toHaveTextContent("kg · Week starts Monday · Rest 1:30");
  });

  it("a failed local profile read still leaves the skeleton and shows the empty profile", async () => {
    const real = db.meta.get.bind(db.meta);
    vi.spyOn(db.meta, "get").mockImplementation(((key: string) =>
      key === "profile" ? Promise.reject(new Error("read failed")) : real(key)) as typeof db.meta.get);
    render(<ProfilePage />);
    expect(await screen.findByText("Add your name")).toBeInTheDocument();
    expect(screen.queryByTestId("profile-skeleton")).toBeNull();
    vi.restoreAllMocks();
  });

  it("the rest timer picked here shows at once and is saved", async () => {
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Preferences/ }));
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("90");
    fireEvent.change(select, { target: { value: "150" } });
    expect(select.value).toBe("150");
    await waitFor(async () => expect((await db.meta.get("default_rest_sec"))?.value).toBe(150));
  });

  it("changing the unit updates the summary and the weight field", async () => {
    await seedSaved();
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Preferences/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Kilograms (kg)" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Body/ })).toHaveTextContent("80 kg"));
  });

  it("starts the feedback list request when Profile opens", async () => {
    render(<ProfilePage />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/feedback"));
  });

  it("with lb, height is feet and inches, BMI still uses cm, and a blur without edits saves nothing", async () => {
    await seedSaved();
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Body/ }));
    expect(screen.queryByLabelText("Height (cm)")).toBeNull();
    const ft = screen.getByLabelText("Height (ft)") as HTMLInputElement;
    const inch = screen.getByLabelText("Height (in)") as HTMLInputElement;
    expect(ft.value).toBe("5");
    expect(inch.value).toBe("10.9");
    expect(screen.getByTestId("bmi-block")).toHaveTextContent("BMI24.7 · Healthy");
    fireEvent.blur(ft);
    await new Promise((r) => setTimeout(r, 50));
    expect(await db.measurements.where("type").equals("height").count()).toBe(1);
    // One tenth of an inch (0.25 cm) is a real change.
    fireEvent.change(inch, { target: { value: "11" } });
    fireEvent.blur(inch);
    await waitFor(async () => expect(await db.measurements.where("type").equals("height").count()).toBe(2));
    fireEvent.change(ft, { target: { value: "6" } });
    fireEvent.change(inch, { target: { value: "0" } });
    fireEvent.blur(inch);
    await waitFor(async () => {
      const rows = await db.measurements.where("type").equals("height").toArray();
      expect(rows.some((r) => r.value === 182.9)).toBe(true);
    });
  });

  it("5 ft 12 in carries to 6 ft 0 in and saves 182.9 cm", async () => {
    await seedSaved();
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Body/ }));
    fireEvent.change(screen.getByLabelText("Height (ft)"), { target: { value: "5" } });
    const inch = screen.getByLabelText("Height (in)");
    fireEvent.change(inch, { target: { value: "12" } });
    fireEvent.blur(inch);
    await waitFor(async () => {
      const rows = await db.measurements.where("type").equals("height").toArray();
      expect(rows.some((r) => r.value === 182.9)).toBe(true);
    });
    await waitFor(() => {
      expect((screen.getByLabelText("Height (ft)") as HTMLInputElement).value).toBe("6");
      expect((screen.getByLabelText("Height (in)") as HTMLInputElement).value).toBe("0");
    });
  });

  it("empty or cleared feet or inches save nothing", async () => {
    await seedSaved();
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Body/ }));
    const ft = screen.getByLabelText("Height (ft)");
    const inch = screen.getByLabelText("Height (in)");
    // Feet cleared, inches left: must not become a 27.7 cm height.
    fireEvent.change(ft, { target: { value: "" } });
    fireEvent.blur(ft);
    // Both empty.
    fireEvent.change(inch, { target: { value: "" } });
    fireEvent.blur(inch);
    // Inches only, feet filled with junk.
    fireEvent.change(ft, { target: { value: "abc" } });
    fireEvent.change(inch, { target: { value: "5" } });
    fireEvent.blur(inch);
    await new Promise((r) => setTimeout(r, 80));
    const rows = await db.measurements.where("type").equals("height").toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].value).toBe(180);
  });

  it("with kg, height stays in cm", async () => {
    await seedSaved();
    await db.meta.put({ key: "settings", value: { unit: "kg" } });
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Body/ }));
    expect(screen.queryByLabelText("Height (ft)")).toBeNull();
    expect((screen.getByLabelText("Height (cm)") as HTMLInputElement).value).toBe("180");
  });

  it("Body rows keep their accessible names, show BMI and save on blur", async () => {
    await seedSaved();
    await db.meta.put({ key: "settings", value: { unit: "kg" } });
    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Body/ }));
    const height = screen.getByLabelText("Height (cm)") as HTMLInputElement;
    const weight = screen.getByLabelText("Weight (kg)") as HTMLInputElement;
    expect(height.value).toBe("180");
    expect(weight.value).toBe("80");
    expect(screen.getByTestId("bmi-block")).toHaveTextContent("BMI24.7 · Healthy");
    expect(screen.getByTestId("bmi-bar")).toBeInTheDocument();
    expect(screen.getByTestId("bmi-dot").style.left).toBe("48.5%");
    expect(screen.getByText("cm")).toBeInTheDocument();
    expect(screen.getByText("Changing weight adds an entry to Progress, Measurements.")).toBeInTheDocument();
    fireEvent.change(height, { target: { value: "185" } });
    fireEvent.blur(height);
    await waitFor(async () => {
      const rows = await db.measurements.where("type").equals("height").toArray();
      expect(rows.some((r) => r.value === 185)).toBe(true);
    });
  });
});
