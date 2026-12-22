import type { ReminderStore } from "../reminderJob";

/** The parts of a ReminderStore a gym-day reminder test does not care about: nothing sent before, no workouts. */
export const noSends: Pick<ReminderStore, "claimSend" | "releaseSend" | "hasWorkout"> = {
  claimSend: async () => "new",
  releaseSend: async () => {},
  hasWorkout: async () => false,
};
