// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NewExerciseForm } from "@/components/NewExerciseForm";
import { resetExerciseAi } from "@/lib/exerciseGuess";

vi.mock("@/lib/catalogue", () => ({ loadCatalogue: async () => ({ list: [], byId: new Map() }) }));
vi.mock("@/components/routines/SaveFromLink", () => ({ fetchLinkDetails: async () => null, fetchLinkThumbnail: async () => null }));

const nameBox = () => screen.getByPlaceholderText("e.g. Lever Hip Abduction");
const row = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Pending = { name: string; resolve: (r: Response) => void };
let pending: Pending[];
beforeEach(() => {
  resetExerciseAi();
  pending = [];
  vi.stubGlobal("fetch", vi.fn((_u: string, init: RequestInit) => new Promise<Response>((resolve) => pending.push({ name: JSON.parse(init.body as string).name, resolve }))));
});
const blur = (v: string) => { fireEvent.change(nameBox(), { target: { value: v } }); fireEvent.blur(nameBox()); };

describe("form races", () => {
  it("answers out of order: only the answer for the current name is applied", async () => {
    render(<NewExerciseForm onCreated={() => {}} />);
    blur("Foo A");
    await waitFor(() => expect(pending.length).toBe(1));
    blur("Foo B");
    await waitFor(() => expect(pending.length).toBe(2));
    await act(async () => pending[1].resolve(json({ type: "Strength", primary: ["Back"], secondary: [], equipment: "Cable" })));
    await act(async () => pending[0].resolve(json({ type: "Strength", primary: ["Chest"], secondary: [], equipment: "Barbell" })));
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Back"));
    expect(row("Primary muscles")).not.toHaveTextContent("Chest");
  });

  it("two quick blurs on the same name send one request", async () => {
    render(<NewExerciseForm onCreated={() => {}} />);
    blur("Foo A");
    fireEvent.blur(nameBox());
    await waitFor(() => expect(pending.length).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(pending.length).toBe(1);
  });

  it("user picks muscles while waiting: the late answer does not overwrite them, Create stays usable", async () => {
    render(<NewExerciseForm onCreated={() => {}} />);
    blur("Foo A");
    await waitFor(() => expect(pending.length).toBe(1));
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeDisabled(); // no muscle yet, same as before
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Calves" }));
    await act(async () => pending[0].resolve(json({ type: "Cardio", primary: ["Chest"], secondary: [], equipment: "Barbell" })));
    await waitFor(() => expect(screen.queryByText("Checking the name…")).toBeNull());
    expect(row("Primary muscles")).toHaveTextContent("Calves");
    expect(row("Primary muscles")).not.toHaveTextContent("Chest");
    expect(row("Type")).toHaveTextContent("Strength");
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeEnabled();
  });

  it("Create is enabled while the AI is still pending once a muscle is picked", async () => {
    render(<NewExerciseForm onCreated={() => {}} />);
    blur("Foo A");
    await waitFor(() => expect(pending.length).toBe(1));
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeEnabled();
  });

  it("name cleared while waiting: no stale answer, no stuck busy note", async () => {
    render(<NewExerciseForm onCreated={() => {}} />);
    blur("Foo A");
    await waitFor(() => expect(pending.length).toBe(1));
    fireEvent.change(nameBox(), { target: { value: "" } });
    await act(async () => pending[0].resolve(json({ type: "Strength", primary: ["Chest"], secondary: [], equipment: "Barbell" })));
    await waitFor(() => expect(screen.queryByText("Checking the name…")).toBeNull());
    expect(row("Primary muscles")).toHaveTextContent("Choose");
  });

  it("A, then B, then back to A before A answers: A applied exactly once, no stuck note", async () => {
    render(<NewExerciseForm onCreated={() => {}} />);
    blur("Foo A");
    await waitFor(() => expect(pending.length).toBe(1));
    blur("Foo B");
    await waitFor(() => expect(pending.length).toBe(2));
    blur("Foo A");
    await act(async () => pending[0].resolve(json({ type: "Strength", primary: ["Chest"], secondary: [], equipment: "Barbell" })));
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Chest"));
    await act(async () => pending[1].resolve(json({ type: "Strength", primary: ["Back"], secondary: [], equipment: "Cable" })));
    await waitFor(() => expect(screen.queryByText("Checking the name…")).toBeNull());
    expect(row("Primary muscles")).toHaveTextContent("Chest");
  });

  it("keyword fallback still fills when the AI answers 401 or 429", async () => {
    render(<NewExerciseForm onCreated={() => {}} />);
    blur("Cable curl");
    await waitFor(() => expect(pending.length).toBe(1));
    await act(async () => pending[0].resolve(json({ error: "unauthorized" }, 401)));
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
  });
});
