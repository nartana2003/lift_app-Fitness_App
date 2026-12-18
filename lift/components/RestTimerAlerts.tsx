"use client";

import { useRestTimerPush } from "@/lib/restTimerPushClient";

/** Mounted once in the root layout: schedules the "Rest over" push on every screen, not only the workout. */
export function RestTimerAlerts() {
  useRestTimerPush();
  return null;
}
