// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/profile/edit",
  useSearchParams: () => new URLSearchParams(),
}));

import EditProfilePage from "@/app/(tabs)/profile/edit/page";

// Edit profile: the fields moved off the Profile tab. Each still autosaves to
// this device like it did there, and the age follows the date of birth.

const stored = async () => (await db.meta.get("profile"))?.value as Record<string, string> | undefined;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("Edit profile", () => {
  it("has a Profile back link, the title and the saved values", async () => {
    await db.meta.put({ key: "profile", value: { name: "Sam Lifter", email: "sam@example.com", phone: "+1 555 0100", gender: "female", birth_date: "2000-01-15" } });
    render(<EditProfilePage />);
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("href", "/profile");
    expect(screen.getByRole("heading", { name: "Edit profile" })).toBeInTheDocument();
    expect(await screen.findByLabelText("Name")).toHaveValue("Sam Lifter");
    expect(screen.getByLabelText("Email")).toHaveValue("sam@example.com");
    expect(screen.getByLabelText("Mobile phone")).toHaveValue("+1 555 0100");
    expect(screen.getByRole("button", { name: "Female" })).toHaveClass("chip-on");
    expect(screen.getByLabelText(/^Date of birth/)).toHaveValue("2000-01-15");
    expect(screen.getByText("S")).toBeInTheDocument();
    expect(screen.getByLabelText("Change profile picture")).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded yet/)).toBeNull();
  });

  it("shows nothing editable until the profile has loaded", () => {
    render(<EditProfilePage />);
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("every field saves on its own", async () => {
    render(<EditProfilePage />);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Nat Tester" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "nat@example.com" } });
    fireEvent.change(screen.getByLabelText("Mobile phone"), { target: { value: "+1 555 0199" } });
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
    fireEvent.change(screen.getByLabelText(/^Date of birth/), { target: { value: "1995-04-02" } });
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(await stored()).toEqual({ name: "Nat Tester", email: "nat@example.com", phone: "+1 555 0199", gender: "other", birth_date: "1995-04-02" });
  });

  it("a second tap on the picked gender clears it", async () => {
    await db.meta.put({ key: "profile", value: { name: "Sam", email: "", phone: "", gender: "male", birth_date: "" } });
    render(<EditProfilePage />);
    // The Gender <label> wraps the chips, so the first chip's accessible name holds every chip label.
    const male = await screen.findByText("Male");
    expect(male).toHaveClass("chip-on");
    fireEvent.click(male);
    expect(male).toHaveClass("chip");
    expect(male).not.toHaveClass("chip-on");
    fireEvent.click(screen.getByRole("button", { name: "Prefer not to say" }));
    expect(screen.getByRole("button", { name: "Prefer not to say" })).toHaveClass("chip-on");
    await waitFor(async () => expect((await stored())?.gender).toBe("prefer_not"));
  });

  it("the date of birth label shows the age", async () => {
    render(<EditProfilePage />);
    const dob = await screen.findByLabelText("Date of birth");
    const d = new Date();
    const born = `${d.getFullYear() - 23}-01-01`;
    fireEvent.change(dob, { target: { value: born } });
    expect(screen.getByLabelText("Date of birth · 23 years old")).toHaveValue(born);
  });

  it("a saved photo shows with a Remove photo button that clears it", async () => {
    await db.meta.put({ key: "avatar", value: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" });
    render(<EditProfilePage />);
    expect(await screen.findByAltText("Profile picture")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    await waitFor(() => expect(screen.queryByAltText("Profile picture")).toBeNull());
    expect(await db.meta.get("avatar")).toBeUndefined();
  });

  it("a picture that cannot be read says so", async () => {
    render(<EditProfilePage />);
    await screen.findByLabelText("Name");
    // jsdom has no createImageBitmap, so resizing fails like an unreadable file would.
    fireEvent.change(screen.getByLabelText("Change profile picture"), { target: { files: [new File(["x"], "me.png", { type: "image/png" })] } });
    expect(await screen.findByText("Could not use that picture")).toBeInTheDocument();
    expect(await db.meta.get("avatar")).toBeUndefined();
  });
});
