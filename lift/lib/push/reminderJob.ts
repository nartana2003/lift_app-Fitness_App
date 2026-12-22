/**
 * Server-only. GET or POST /api/cron/reminders, called HOURLY with the header
 * `Authorization: Bearer <CRON_SECRET>`. Two schedulers call it:
 * - Supabase pg_cron + pg_net (migration 0011_push_schedule.sql), on time, with
 *   POST. It does nothing until its two secrets are in Supabase Vault.
 * - .github/workflows/reminders.yml (GitHub Actions, needs the APP_URL and
 *   CRON_SECRET repository secrets), with GET. GitHub often starts it hours
 *   late, so it is only a backup.
 * lift/vercel.json does NOT list it: the account is on Vercel Hobby (free),
 * which only allows daily crons and rejects the whole deployment if any cron is
 * hourly.
 *
 * What it does, for every subscribed user:
 * - sends the gym-day reminder push when it is due (lib/push/schedule.ts), late
 *   by at most DEFAULT_WINDOW_MIN = 60 minutes. With `extras` (the route wires
 *   them) it has signed Skip today / Snooze buttons (lib/push/reminderAction.ts);
 * - sends "Your weekly / monthly summary is ready" (lib/push/summaryPush.ts)
 *   when that period has a finished workout.
 * Each push is recorded in push_sends before it is sent, so overlapping runs
 * send it once. Without that table (migration 0011 not applied) reminders still
 * go out as before and summaries wait. Subscriptions the push service reports
 * gone (404/410) are deleted.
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
import { DEFAULT_WINDOW_MIN, localParts, normalizeServerReminder, reminderDue, reminderPayload, safeTimeZone, shiftDate, timeForDate, type DueReminder } from "./schedule";
import type { PushSender } from "./send";
import { summariesDue, summaryPayload, SUMMARY_TTL_SEC } from "./summaryPush";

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

/** "taken": already sent, or being sent by another run. "unknown": it could not be recorded. */
export type Claim = "new" | "taken" | "unknown";

export interface ReminderStore {
  loadTargets(now: Date): Promise<ReminderTarget[]>;
  removeSubscription(endpoint: string): Promise<void>;
  /** Records that this push is being sent. Only one caller gets "new" for a user and key. */
  claimSend(userId: string, key: string): Promise<Claim>;
  /** Undoes claimSend after nothing could be delivered. */
  releaseSend(userId: string, key: string): Promise<void>;
  /** Whether a finished workout started in [from, to). */
  hasWorkout(userId: string, from: Date, to: Date): Promise<boolean>;
}

export type ReminderJobResult = { users: number; due: number; sent: number; failed: number; removed: number };

/** Cap on pushes in one run, so a bad row set cannot fan out without limit. */
export const MAX_SENDS_PER_RUN = 5000;

/** Optional parts of the job; without them the gym-day reminder has no buttons. */
export type ReminderJobExtras = {
  /** Signs a Skip / Snooze token for a user and local date. */
  signAction?: (userId: string, date: string) => string;
};

/** One push to all of a user's devices. `once`: do not send it when it cannot be recorded. */
type Push = { key: string; payload: string; once?: boolean; ttlSec?: number };

/** The reminder time is part of the key, so a reminder moved to later the same day still comes. */
function reminderKey(due: DueReminder, t: ReminderTarget): string {
  const r = normalizeServerReminder(t.reminders);
  return due.kind === "gym" ? `gym:${due.date}:${timeForDate(r, due.date, t.dateTimes)}` : `snooze:${r.snoozedUntil}`;
}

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
    const pushes: Push[] = [];
    const withActions = (p: object, date: string) => {
      if (!extras.signAction) return p;
      return { ...p, actions: reminderActions(normalizeNudgeReminder(t.reminders).snoozeMin), token: extras.signAction(t.userId, date) };
    };
    const due = reminderDue(t.reminders, t.gymDates, now, t.timezone, windowMin, t.dateTimes);
    if (due) {
      const date = due.kind === "gym" ? due.date : localParts(now, safeTimeZone(t.timezone)).date;
      pushes.push({ key: reminderKey(due, t), payload: JSON.stringify(withActions(reminderPayload(due), date)) });
    }
    for (const s of summariesDue(now, t.timezone)) {
      // When the workouts cannot be read, the next run tries again.
      if (!(await store.hasWorkout(t.userId, s.from, s.to).catch(() => false))) continue;
      pushes.push({ key: `summary:${s.kind}:${s.date}`, payload: JSON.stringify(summaryPayload(s)), once: true, ttlSec: SUMMARY_TTL_SEC });
    }
    const gone = new Set<string>();
    for (const push of pushes) {
      if (budget <= 0) return out;
      const claim = await store.claimSend(t.userId, push.key).catch((): Claim => "unknown");
      if (claim === "taken" || (claim === "unknown" && push.once)) continue;
      out.due++;
      let delivered = false;
      for (const sub of t.subscriptions) {
        if (gone.has(sub.endpoint)) continue;
        if (budget-- <= 0) return out;
        let res;
        try {
          res = await send(sub, push.payload, push.ttlSec);
        } catch {
          res = { ok: false as const, gone: false };
        }
        if (res.ok) {
          out.sent++;
          delivered = true;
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
      if (!delivered && claim === "new") await store.releaseSend(t.userId, push.key).catch(() => undefined);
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

      const { data: profiles, error: profilesError } = await admin.from("profiles").select("id, timezone, reminders").in("id", ids);
      // Without the time zones everything would go out at the wrong hour; the next run tries again.
      if (profilesError) throw new Error("profiles unavailable");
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
    async claimSend(userId, key) {
      const { error } = await admin.from("push_sends").insert({ user_id: userId, key });
      if (!error) return "new";
      return error.code === "23505" ? "taken" : "unknown"; // 23505: the row is already there
    },
    async releaseSend(userId, key) {
      await admin.from("push_sends").delete().eq("user_id", userId).eq("key", key);
    },
    async hasWorkout(userId, from, to) {
      const { data, error } = await admin
        .from("workouts")
        .select("id")
        .eq("user_id", userId)
        .not("ended_at", "is", null)
        .gte("started_at", from.toISOString())
        .lt("started_at", to.toISOString())
        .limit(1);
      if (error) throw new Error("workouts unavailable");
      return data.length > 0;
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
