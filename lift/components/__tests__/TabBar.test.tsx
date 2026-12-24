// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { db } from "@/lib/offline/db";

let path = "/";
vi.mock("next/navigation", () => ({
  usePathname: () => path,
}));

import { TabBar } from "@/components/TabBar";

const labels = () => screen.getAllByRole("link").map((a) => a.textContent?.replace("Beta", ""));

beforeEach(async () => {
  path = "/";
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("TabBar", () => {
  it("shows Home, Food, Exercises, Coach, Progress, Profile in that order", () => {
    render(<TabBar />);
    expect(labels()).toEqual(["Home", "Food", "Exercises", "Coach", "Progress", "Profile"]);
    expect(screen.getByRole("link", { name: "Coach, beta" })).toHaveAttribute("href", "/coach");
  });

  it("links Food to /food and marks only it active there", () => {
    path = "/food";
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Food" })).toHaveAttribute("href", "/food");
    expect(screen.getByRole("link", { name: "Food" })).toHaveClass("font-semibold");
    expect(screen.getByRole("link", { name: "Home" })).not.toHaveClass("font-semibold");
  });

  it("shows the Beta badge on Coach only, keeping the accessible name Coach, beta", () => {
    render(<TabBar />);
    expect(screen.getAllByText("Beta")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Coach, beta" })).toHaveTextContent("Beta");
    expect(screen.getByRole("link", { name: "Home" })).not.toHaveTextContent("Beta");
    expect(screen.getByRole("link", { name: "Profile" })).not.toHaveTextContent("Beta");
  });

  it("marks Coach active on /coach and only Coach", () => {
    path = "/coach";
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Coach, beta" })).toHaveClass("font-semibold");
    expect(screen.getByRole("link", { name: "Home" })).not.toHaveClass("font-semibold");
    expect(screen.getByRole("link", { name: "Profile" })).not.toHaveClass("font-semibold");
  });

  it("keeps Home active on /history and Profile active on /profile", () => {
    path = "/history/abc";
    const { unmount } = render(<TabBar />);
    expect(screen.getByRole("link", { name: "Home" })).toHaveClass("font-semibold");
    unmount();
    path = "/profile";
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Profile" })).toHaveClass("font-semibold");
    expect(screen.getByRole("link", { name: "Coach, beta" })).not.toHaveClass("font-semibold");
  });

  it("shows no Resume item while a workout is running (Home has the Resume button)", async () => {
    await db.active.put({ key: "active", id: "w1", started_at: new Date().toISOString(), routine_id: null, name: null, exercises: [] });
    render(<TabBar />);
    await new Promise((r) => setTimeout(r, 50));
    expect(labels()).toEqual(["Home", "Food", "Exercises", "Coach", "Progress", "Profile"]);
  });

  it("is fixed to the bottom of the screen on its own layer", () => {
    render(<TabBar />);
    expect(screen.getByRole("navigation")).toHaveClass("fixed", "bottom-0", "inset-x-0", "transform-gpu");
  });

  it("gives every item an equal share", () => {
    render(<TabBar />);
    for (const li of screen.getAllByRole("listitem")) expect(li).toHaveClass("flex-1", "min-w-0");
  });
});
