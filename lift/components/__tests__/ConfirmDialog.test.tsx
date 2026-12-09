// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { confirmDialog, ConfirmDialogHost, type ConfirmOptions } from "@/components/ConfirmDialog";

const DELETE: ConfirmOptions = { title: "Delete this workout?", body: "Nothing will be saved.", confirmLabel: "Delete", cancelLabel: "Keep", destructive: true };

/** Renders the host plus a trigger button, focuses the trigger and asks. */
function ask(o: ConfirmOptions = DELETE) {
  const view = render(
    <>
      <button type="button">Trigger</button>
      <ConfirmDialogHost />
    </>,
  );
  const trigger = screen.getByRole("button", { name: "Trigger" });
  trigger.focus();
  let answer!: Promise<boolean>;
  act(() => {
    answer = confirmDialog(o);
  });
  return { answer, trigger, view, dialog: screen.getByRole("alertdialog") };
}

describe("ConfirmDialog", () => {
  it("shows the title, the explanation and two labelled buttons, cancel first", () => {
    const { dialog } = ask();
    expect(screen.getByRole("alertdialog", { name: "Delete this workout?" })).toBe(dialog);
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("Nothing will be saved.");
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["Keep", "Delete"]);
  });

  it("confirm resolves true and closes", async () => {
    const { answer, dialog } = ask();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("cancel resolves false and closes", async () => {
    const { answer, dialog } = ask();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep" }));
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("a tap on the backdrop cancels, a tap on the card does not", async () => {
    const { answer, dialog } = ask();
    fireEvent.click(dialog);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(dialog.parentElement!);
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Escape cancels", async () => {
    const { answer } = ask();
    fireEvent.keyDown(document, { key: "Escape" });
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("focus starts on cancel, Tab stays inside, and focus returns to the trigger on close", async () => {
    const { answer, dialog, trigger } = ask();
    const [keep, del] = within(dialog).getAllByRole("button");
    expect(keep).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(del).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(keep).toHaveFocus();
    trigger.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(keep).toHaveFocus();
    fireEvent.click(keep);
    await answer;
    expect(trigger).toHaveFocus();
  });

  it("locks page scroll while open and restores it after", async () => {
    document.body.style.overflow = "auto";
    const { answer, dialog } = ask();
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep" }));
    await answer;
    expect(document.body.style.overflow).toBe("auto");
  });

  it("destructive actions use the bad colour; others do not; cancel defaults to Cancel; no body means no description", async () => {
    const { dialog, view } = ask();
    expect(within(dialog).getByRole("button", { name: "Delete" })).toHaveClass("text-bad");
    view.unmount();
    const plain = ask({ title: "Import sample workouts?", confirmLabel: "Import" });
    expect(within(plain.dialog).getByRole("button", { name: "Import" })).not.toHaveClass("text-bad");
    expect(within(plain.dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(plain.dialog).not.toHaveAttribute("aria-describedby");
  });

  it("a newer question replaces an open one, which counts as cancelled", async () => {
    const { answer } = ask();
    let second!: Promise<boolean>;
    act(() => {
      second = confirmDialog({ title: "Delete this photo?", confirmLabel: "Delete" });
    });
    await expect(answer).resolves.toBe(false);
    expect(screen.getByRole("alertdialog", { name: "Delete this photo?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await expect(second).resolves.toBe(true);
  });

  it("unmounting the host cancels an open question, and asking with no host rejects", async () => {
    const { answer, view } = ask();
    view.unmount();
    await expect(answer).resolves.toBe(false);
    await expect(confirmDialog(DELETE)).rejects.toThrow("ConfirmDialogHost is not mounted");
  });
});
