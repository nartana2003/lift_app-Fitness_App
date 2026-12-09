// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { MeasurementsTab } from "@/components/progress/MeasurementsTab";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.measurements.put({ id: "m1", type: "body_fat", value: 18, date: "2026-11-01" });
});

describe("MeasurementsTab: delete an entry", () => {
  it("asks first: Cancel keeps the entry, Delete removes and queues it", async () => {
    render(
      <>
        <MeasurementsTab />
        <ConfirmDialogHost />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Body fat/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    let dialog = await screen.findByRole("alertdialog", { name: "Delete this entry?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(await db.measurements.get("m1")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    dialog = await screen.findByRole("alertdialog", { name: "Delete this entry?" });
    expect(within(dialog).getByRole("button", { name: "Delete" })).toHaveClass("text-bad");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(async () => expect(await db.measurements.get("m1")).toBeUndefined());
    expect((await db.outbox.toArray()).some((o) => o.op === "delete" && (o.row as { id: string }).id === "m1")).toBe(true);
    // The measurement sheet stays open behind the card.
    expect(screen.getByRole("heading", { name: "Body fat" })).toBeInTheDocument();
  });
});
