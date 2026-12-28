/**
 * Server-only. GET /api/cron/reminders, called every 5 minutes with the header
 * `Authorization: Bearer <CRON_SECRET>` by Supabase pg_cron + pg_net
 * (supabase/migrations/0011_reminder_timer.sql; setup in the README).
 * .github/workflows/reminders.yml calls it too, as a backup. lift/vercel.json
 * does NOT list it: the account is on Vercel Hobby (free), which only allows
 * daily crons and rejects the whole deployment if any cron runs more often.
 *
 * A reminder stays due for DEFAULT_WINDOW_MIN, so many runs see it. Each run
 * claims it first (a row in reminder_sends) and sends only if the claim is new,
 * which also makes overlapping runs safe. If it reached no device and a retry
 * could help, the claim is released for the next run. A run killed between the
 * claim and the send loses that reminder, rather than risk sending it twice.
 *
 * What it does:
 * sends the gym-day reminder push to every subscribed user whose reminder is
 * due (lib/push/schedule.ts). Subscriptions the push service reports gone
 * (404/410) are deleted. With `extras` (the route wires them) it puts signed
 * Skip today / Snooze buttons on planned-day pushes (lib/push/reminderAction.ts).
 * It also sends "Your weekly / monthly summary is ready" (lib/push/summaryPush.ts)
 * when that period has a finished workout, claimed and released the same way.
 *
 * Order: CRON_SECRET bearer check (401) -> config check (503 unavailable when
 * VAPID or the service-role key is missing) -> load -> send. Data access is
 * behind ReminderStore so tests use an in-memory fake, never Supabase.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isCronAuthorized } from "../cronAuth";
import { reportFailure } from "../monitoring/report";
import { flushReports, monitorReminders } from "../monitoring/server";
import { adminConfiguredFrom, toPushSub, vapidConfiguredFrom, type PushEnv, type PushSub } from "./endpoint";
import { normalizeNudgeReminder, reminderActions } from "./nudges";
import { signActionToken } from "./reminderAction";
import { DEFAULT_WINDOW_MIN, localParts, reminderDue, reminderPayload, safeTimeZone, shiftDate } from "./schedule";
import type { PushSender } from "./send";
import { savedWeekStart, summariesDue, summaryPayload, SUMMARY_TTL_SEC } from "./summaryPush";

export type ReminderTarget = {
  userId: string;
  timezone: string;
  /** profiles.reminders (jsonb), normalised by reminderDue and savedWeekStart. */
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
  /** Records the reminder due at `dueAt` (ISO) as sent; false when it already was. */
  claim(userId: string, dueAt: string): Promise<boolean>;
  /** Undoes a claim, so a later run sends the reminder. */
  release(userId: string, dueAt: string): Promise<void>;
  /** Whether a finished workout started in [from, to). Without it no summary is sent. */
  hasWorkout?(userId: string, from: Date, to: Date): Promise<boolean>;
}

/**
 * Counts for one run, reminders and summaries together. `due` is the ones this
 * run had to send: one that an earlier run already sent is not counted, so a
 * quiet run is all zeros after `users`. `failed` is failed pushes, plus
 * reminders and summaries that could not be claimed.
 */
export type ReminderJobResult = { users: number; due: number; sent: number; failed: number; removed: number };

/** Cap on pushes in one run, so a bad row set cannot fan out without limit. */
export const MAX_SENDS_PER_RUN = 5000;

/** Optional parts of the job; without them the gym-day reminder has no buttons. */
export type ReminderJobExtras = {
  /** Signs a Skip / Snooze token for a user and local date. */
  signAction?: (userId: string, date: string) => string;
};

/** One message for all of a user's devices. `claimAt` is its reminder_sends due_at. */
type Message = { claimAt: string; payload: string; ttlSec?: number };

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
    if (budget <= 0) break;
    const messages: Message[] = [];
    const due = reminderDue(t.reminders, t.gymDates, now, t.timezone, windowMin, t.dateTimes);
    if (due) {
      const date = due.kind === "gym" ? due.date : localParts(now, safeTimeZone(t.timezone)).date;
      const buttons = extras.signAction
        ? { actions: reminderActions(normalizeNudgeReminder(t.reminders).snoozeMin), token: extras.signAction(t.userId, date) }
        : {};
      messages.push({ claimAt: due.dueAt, payload: JSON.stringify({ ...reminderPayload(due), ...buttons }) });
    }
    for (const s of summariesDue(now, t.timezone, windowMin, savedWeekStart(t.reminders))) {
      try {
        if (!(await store.hasWorkout?.(t.userId, s.from, s.to))) continue;
      } catch {
        continue; // the workouts could not be read: the next run tries again
      }
      messages.push({ claimAt: s.claimAt, payload: JSON.stringify(summaryPayload(s)), ttlSec: SUMMARY_TTL_SEC });
    }

    const gone = new Set<string>();
    for (const m of messages) {
      if (budget <= 0) break;
      try {
        if (!(await store.claim(t.userId, m.claimAt))) continue;
      } catch {
        // Sending unclaimed would repeat on every run, so leave it for the next one.
        out.due++;
        out.failed++;
        continue;
      }
      out.due++;
      let delivered = false;
      let retry = false;
      for (const sub of t.subscriptions) {
        if (gone.has(sub.endpoint)) continue;
        if (budget-- <= 0) {
          retry = true;
          break;
        }
        let res;
        try {
          res = await send(sub, m.payload, m.ttlSec);
        } catch {
          res = { ok: false as const, gone: false };
        }
        if (res.ok) {
          out.sent++;
          delivered = true;
          continue;
        }
        out.failed++;
        if (!res.gone) {
          retry = true;
          continue;
        }
        gone.add(sub.endpoint);
        try {
          await store.removeSubscription(sub.endpoint);
          out.removed++;
        } catch {
          // left for the next reminder
        }
      }
      // A message that reached any device is not repeated for the others.
      if (!delivered && retry) {
        try {
          await store.release(t.userId, m.claimAt);
        } catch {
          // stays claimed: this message is lost, the others are not
        }
      }
    }
  }
  return out;
}

const MAX_ROWS = 5000;

const UNIQUE_VIOLATION = "23505";
const NO_COLUMN = "42703";
/** No reminder_sends table (Postgres, PostgREST): migration 0011 is not applied yet. */
const NO_TABLE = ["42P01", "PGRST205"];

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
      // Guessing the settings would send at the wrong time; the next run retries.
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
      const { data: planned, error: plannedError } =
        withTimes.error?.code === NO_COLUMN ? await plannedQuery("user_id, date") : withTimes;
      if (plannedError) throw new Error("planned_days unavailable");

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
    async claim(userId, dueAt) {
      const { error } = await admin.from("reminder_sends").insert({ user_id: userId, due_at: dueAt });
      if (!error || NO_TABLE.includes(error.code)) return true;
      if (error.code === UNIQUE_VIOLATION) return false;
      throw new Error("claim failed");
    },
    async release(userId, dueAt) {
      const { error } = await admin.from("reminder_sends").delete().eq("user_id", userId).eq("due_at", dueAt);
      if (error && !NO_TABLE.includes(error.code)) throw new Error("release failed");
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
    const result = await monitorReminders(async () =>
      runReminderJob(deps.store(), deps.send(), deps.now?.() ?? new Date(), DEFAULT_WINDOW_MIN, deps.extras?.() ?? {}),
    );
    // A subscription that is gone also counts as failed, but removing it is normal.
    const failed = result.failed - result.removed;
    if (failed > 0) reportFailure("push", { job: "reminders", failed });
    return Response.json(result);
  } catch (e) {
    reportFailure("cron", { job: "reminders" }, e);
    return Response.json({ error: "failed" }, { status: 500 });
  } finally {
    await flushReports();
  }
}
