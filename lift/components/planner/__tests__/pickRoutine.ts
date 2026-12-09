import { fireEvent, screen, within } from "@testing-library/react";

/** The day panel's Routine row (opens the routine card). */
export const routineRow = () => screen.findByRole("button", { name: /^(Change routine|Routine)/ });

/** Open the routine card from the day panel and tap the routine with this name. */
export async function pickRoutine(name: string) {
  fireEvent.click(await routineRow());
  const card = await screen.findByRole("dialog", { name: "Select a routine" });
  fireEvent.click(within(card).getByRole("button", { name: new RegExp(`^${name}`) }));
}
