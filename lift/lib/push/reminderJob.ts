/**
 * Server-only. GET /api/cron/reminders, called HOURLY with the header
 * `Authorization: Bearer <CRON_SECRET>`. lift/vercel.json does NOT list it:
 * the account is on Vercel Hobby (free), which only allows daily crons and
 * rejects the whole deployment if any cron is hourly. Hourly reminders need
 * one of:
 * - Vercel Cron on a Pro plan: add to the "crons" array in lift/vercel.json
 *     { "path": "/api/cron/reminders", "schedule": "0 * * * *" }
 *   (Vercel sends the Bearer CRON_SECRET header itself);
 * - an external scheduler hitting https://<app>/api/cron/reminders every hour
 *   with that header: Supabase pg_cron + pg_net (net.http_get with the
 *   Authorization header), or a free cron service. The repo ships one:
 *   .github/workflows/reminders.yml (GitHub Actions, needs the APP_URL and
 *   CRON_SECRET repository secrets).
 * A daily call would send most reminders late or not at all (the due window is
 * DEFAULT_WINDOW_MIN = 60 minutes).
 *
 * What it does:
 * sends the gym-day reminder push to every subscribed user whose reminder is
 * due (lib/push/schedule.ts). Subscriptions the push service reports gone
 * (404/410) are deleted. With `extras` (the route wires them) it puts signed
 * Skip today / Snooze buttons on planned-day pushes (lib/push/reminderAction.ts).
 *
 * Order: CRON_SECRET bearer check (401) -> config check (503 unavailable when
 * VAPID or the service-role key is missing) -> load -> send. Data access is
 * behind ReminderStore so tests use an in-memory fake, never Supabase.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isCronAuthorized } from "../cronAuth";
import { adminConfiguredFrom, toPushSub, vapidConfiguredFrom, type PushEnv, type PushSub } from "./endpoint";
import { normalizeNudgeReminder, reminderActions } from "./nudges";
import { signActionToken } from "./reminderAction";
import { DEFAULT_WINDOW_MIN, localParts, reminderDue, reminderPayload, safeTimeZone, shiftDate } from "./schedule";
import type { PushSender } from "./send";

export type ReminderTarget = {
  userId: string;
  timezone: string;
  /** profiles.reminders (jsonb), normalised by reminderDue. */
  reminders: unknown;
  /** planned_days dates with status "planned" around today. */
  gymDates: string[];
  /** Own reminder times of those planned days (date to "HH:MM"). Left out means none. */
  dateTimes?: Record<string, string>;
  subscriptions: PushSub[];
};

export interface ReminderStore {
  loadTargets(now: Date): Promise<ReminderTarget[]>;
  removeSubscription(endpoint: string): Promise<void>;
}

export type ReminderJobResult = { users: number; due: number; sent: number; failed: number; removed: number };

/** Cap on pushes in one run, so a bad row set cannot fan out without limit. */
export const MAX_SENDS_PER_RUN = 5000;

/** Optional parts of the job; without them only the gym-day reminder is sent, with no buttons. */
export type ReminderJobExtras = {
  /** Signs a Skip / Snooze token for a user and local date. */
  signAction?: (userId: string, date: string) => string;
};

export async function runReminderJob(
  store: ReminderStore,
  send: PushSender,
  now: Date = new Date(),
  windowMin: number = DEFAULT_WINDOW_MIN,
  extras: ReminderJobExtras = {},
): Promise<ReminderJobResult> {
  const out: ReminderJobResult = { users: 0, due: 0, sent: 0, failed: 0, removed: 0 };
  const targets = await store.loadTargets(now);
  out.users = targets.length;
  let budget = MAX_SENDS_PER_RUN;
  for (const t of targets) {
    const payloads: string[] = [];
    const withActions = (p: object, date: string) => {
      if (!extras.signAction) return p;
      return { ...p, actions: reminderActions(normalizeNudgeReminder(t.reminders).snoozeMin), token: extras.signAction(t.userId, date) };
    };
    const due = reminderDue(t.reminders, t.gymDates, now, t.timezone, windowMin, t.dateTimes);
    if (due) {
      const date = due.kind === "gym" ? due.date : localParts(now, safeTimeZone(t.timezone)).date;
      payloads.push(JSON.stringify(withActions(reminderPayload(due), date)));
    }
    out.due += payloads.length;
    const gone = new Set<string>();
    for (const payload of payloads) {
      for (const sub of t.subscriptions) {
        if (gone.has(sub.endpoint)) continue;
        if (budget-- <= 0) return out;
        let res;
        try {
          res = await send(sub, payload);
        } catch {
          res = { ok: false as const, gone: false };
        }
        if (res.ok) {
          out.sent++;
          continue;
        }
        out.failed++;
        if (res.gone) {
          gone.add(sub.endpoint);
          try {
            await store.removeSubscription(sub.endpoint);
            out.removed++;
          } catch {
            // left for the next run
          }
        }
      }
    }
  }
  return out;
}

const MAX_ROWS = 5000;

/** ReminderStore backed by the service-role Supabase client (bypasses RLS; server only). */
export function supabaseReminderStore(admin: SupabaseClient): ReminderStore {
  return {
    async loadTargets(now) {
      const { data: subs, error } = await admin.from("push_subscriptions").select("user_id, endpoint, keys").limit(MAX_ROWS);
      if (error || !Array.isArray(subs)) throw new Error("push_subscriptions unavailable");
      const byUser = new Map<string, PushSub[]>();
      for (const s of subs as { user_id: unknown; endpoint: unknown; keys: unknown }[]) {
        const sub = toPushSub({ endpoint: s.endpoint, keys: s.keys });
        if (!sub || typeof s.user_id !== "string") continue;
        byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), sub]);
      }
      const ids = [...byUser.keys()];
      if (!ids.length) return [];

      const { data: profiles } = await admin.from("profiles").select("id, timezone, reminders").in("id", ids);
      // Any time zone's "today" is within a day of UTC's, so this range covers yesterday..tomorrow everywhere.
      const utc = now.toISOString().slice(0, 10);
      const plannedQuery = (columns: string) =>
        admin
          .from("planned_days")
          .select(columns)
          .in("user_id", ids)
          .eq("status", "planned")
          .gte("date", shiftDate(utc, -2))
          .lte("date", shiftDate(utc, 2))
          .limit(MAX_ROWS);
      const withTimes = await plannedQuery("user_id, date, reminder_time");
      // A database without the reminder_time column (migration 0005 not applied) must not stop every reminder.
      const planned = withTimes.error ? (await plannedQuery("user_id, date")).data : withTimes.data;

      const prof = new Map<string, { timezone: unknown; reminders: unknown }>();
      for (const p of (profiles ?? []) as { id: string; timezone: unknown; reminders: unknown }[]) prof.set(p.id, p);
      const dates = new Map<string, string[]>();
      const times = new Map<string, Record<string, string>>();
      for (const d of (planned ?? []) as unknown as { user_id: string; date: unknown; reminder_time: unknown }[]) {
        if (typeof d.date !== "string") continue;
        const date = d.date.slice(0, 10);
        dates.set(d.user_id, [...(dates.get(d.user_id) ?? []), date]);
        // A time column comes back as "HH:MM:SS".
        const at = typeof d.reminder_time === "string" ? d.reminder_time.slice(0, 5) : "";
        if (/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) times.set(d.user_id, { ...times.get(d.user_id), [date]: at });
      }
      return ids.map((userId) => ({
        userId,
        timezone: typeof prof.get(userId)?.timezone === "string" ? (prof.get(userId)!.timezone as string) : "UTC",
        reminders: prof.get(userId)?.reminders ?? null,
        gymDates: dates.get(userId) ?? [],
        dateTimes: times.get(userId) ?? {},
        subscriptions: byUser.get(userId)!,
      }));
    },
    async removeSubscription(endpoint) {
      const { error } = await admin.from("push_subscriptions").delete().eq("endpoint", endpoint);
      if (error) throw new Error("delete failed");
    },
  };
}

export type ReminderCronDeps = {
  env: PushEnv;
  store: () => ReminderStore;
  send: () => PushSender;
  now?: () => Date;
  /** Notification buttons; see ReminderJobExtras. */
  extras?: () => ReminderJobExtras;
};

/** Token signer for the Skip / Snooze buttons, keyed by CRON_SECRET. */
export const actionSigner =
  (secret: string, now: Date) =>
  (userId: string, date: string): string =>
    signActionToken(userId, date, secret, now);

/** Full route handler; the route file only wires the real dependencies. */
export async function handleReminderCron(req: Request, deps: ReminderCronDeps): Promise<Response> {
  // middleware.ts checks this too; the route checks again (lib/cronAuth.ts).
  if (!isCronAuthorized(req.headers.get("authorization"), deps.env.CRON_SECRET)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!vapidConfiguredFrom(deps.env) || !adminConfiguredFrom(deps.env)) {
    return Response.json({ unavailable: true }, { status: 503 });
  }
  try {
    const result = await runReminderJob(deps.store(), deps.send(), deps.now?.() ?? new Date(), DEFAULT_WINDOW_MIN, deps.extras?.() ?? {});
    return Response.json(result);
  } catch {
    return Response.json({ error: "failed" }, { status: 500 });
  }
}
