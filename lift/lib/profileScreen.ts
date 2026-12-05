"use client";

import type { MeasurementRow } from "./offline/db";
import { getAvatar } from "./avatar";
import { latestMeasurement } from "./measurements";
import { getMarkedGymDates, getReminders, type ReminderSettings } from "./reminders";
import { getSettings, type Settings } from "./settings";
import { getRestSec } from "./workout";

export type ProfileLocal = {
  settings: Settings;
  reminders: ReminderSettings;
  plannedDates: string[];
  avatar: string | null;
  height: MeasurementRow | undefined;
  weight: MeasurementRow | undefined;
  rest: number;
};

/**
 * Everything the Profile tab shows from this device, read in one go. The tab
 * waits for this (one live query) instead of separate hooks, so the photo,
 * stats and section summaries appear together instead of one after another.
 */
export async function loadProfileLocal(today: string): Promise<ProfileLocal> {
  const [settings, reminders, plannedDates, avatar, height, weight, rest] = await Promise.all([
    getSettings(),
    getReminders(),
    getMarkedGymDates(today),
    getAvatar(),
    latestMeasurement("height"),
    latestMeasurement("body_weight"),
    getRestSec(""),
  ]);
  return { settings, reminders, plannedDates, avatar, height, weight, rest };
}
