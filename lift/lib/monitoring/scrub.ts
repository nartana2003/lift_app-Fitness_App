/**
 * Privacy filter for everything sent to Sentry (beforeSend and beforeBreadcrumb).
 *
 * It is an allow list: an event is rebuilt from the few parts known to be safe,
 * so food, body, photo and workout contents, emails, request bodies, cookies,
 * headers and query strings cannot get through, and neither can a field that a
 * later SDK version adds. Error messages can quote user data, so only the
 * fixed texts in SAFE_MESSAGES are kept; the error type and the stack stay.
 */
import type { Breadcrumb, ErrorEvent, Exception, StackFrame } from "@sentry/nextjs";

export const REMOVED = "[removed]";

/** What reportFailure() (report.ts) can report, with the fixed text of each. */
export const FAILURE_MESSAGES = {
  ai: "AI request failed",
  cron: "Cron job failed",
  push: "Reminder pushes failed",
  sync: "Sync item moved to dead letters",
  usage: "AI usage not saved",
} as const;
export type FailureKind = keyof typeof FAILURE_MESSAGES;

const TAGS = ["kind", "feature", "reason", "job", "table", "code", "failed"];
const SAFE_TAG = /^[\w /.-]{1,60}$/;

/** Engine, React and app texts that never quote a value. Only the matched part is kept. */
const SAFE_MESSAGES = [
  /^Cannot (?:read|set) properties of (?:null|undefined)/,
  /^(?:null|undefined) is not (?:an object|a function|iterable)/,
  /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)* is not (?:a function|a constructor|defined)$/,
  /^Maximum call stack size exceeded/,
  /^Minified React error #\d+/,
  /^Hydration failed/,
  /^(?:Failed to load chunk|Loading chunk)/,
  /^(?:Failed to fetch|Load failed|fetch failed|NetworkError when attempting to fetch resource)/,
  /^(?:query|insert|select|delete|claim|release) failed$/,
  /^(?:push_subscriptions|profiles|planned_days|workouts) unavailable$/,
];

function cleanMessage(message: string): string {
  for (const safe of SAFE_MESSAGES) {
    const found = safe.exec(message);
    if (found) return found[0];
  }
  return REMOVED;
}

/** Pages whose next path part is an id (an exercise id is its name). */
const ID_PARENTS = ["exercises", "history", "routines", "feedback"];
const SAFE_PART = /^(?:[a-z][a-z_-]*|v\d)$/;

/** A path without its query string, and with ids replaced by ":id". */
export function cleanPath(path: string): string {
  const parts = path.split(/[?#]/)[0].split("/");
  return parts
    .map((part, i) => {
      if (!part || /^\[\w+\]$/.test(part)) return part;
      const isId = ID_PARENTS.includes(parts[i - 1]) && part !== "new";
      return SAFE_PART.test(part) && !isId ? part : ":id";
    })
    .join("/");
}

/** cleanPath for a full address. Only this app's and Supabase's paths are kept, other sites give just the host. */
export function cleanUrl(url: string): string {
  if (url.startsWith("/")) return cleanPath(url);
  try {
    const { protocol, host, hostname, pathname } = new URL(url);
    if (!/^https?:$/.test(protocol)) return REMOVED;
    const known = host === globalThis.location?.host || hostname.endsWith(".supabase.co");
    return `${protocol}//${host}${known ? cleanPath(pathname) : ""}`;
  } catch {
    return REMOVED;
  }
}

/** A script of the built app, of a package, or built into Node. No spaces, so no sentences. */
const SCRIPT = /^(?:.*[\\/])?((?:_next|\.next|node_modules)[\\/][\w@.~$+()[\]!\\/-]+\.[cm]?js)$/;
const NODE_SCRIPT = /^node:[\w/]+$/;
const SAFE_FILE = /^[\w@.~$+()[\]!\\/:-]+$/;
const SAFE_FUNCTION = /^(?:(?:async|new|get|set) )*[\w$.#<>?]+(?: \[as [\w$]+\])?$/;

/** The script of a frame, or undefined when it is not one. The part before the app's folder is cut if it has odd characters. */
function cleanFile(file = ""): string | undefined {
  const path = file.split(/[?#]/)[0];
  if (NODE_SCRIPT.test(path)) return path;
  const script = SCRIPT.exec(path)?.[1];
  return script && (SAFE_FILE.test(path) ? path : script);
}

/**
 * The browser and Node put the error message at the top of the stack text, so
 * a line of a multi-line message can be read as a frame. Kept are only frames
 * with a line number and a real script whose file name is not in the message.
 */
function cleanFrames(frames: StackFrame[], message: string): StackFrame[] {
  // The SDK decodes file names, so look in the decoded message too.
  const texts = [message, message.replace(/%([0-7][\da-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))];
  return frames.flatMap((f) => {
    const filename = cleanFile(f.filename);
    const name = filename?.split(/[\\/]/).at(-1);
    if (!filename || !name || !f.lineno || texts.some((t) => t.includes(name))) return [];
    return {
      filename,
      function: f.function && SAFE_FUNCTION.test(f.function) ? f.function : "?",
      lineno: f.lineno,
      colno: f.colno,
      in_app: f.in_app,
    };
  });
}

const cleanException = (e: Exception): Exception => ({
  type: e.type && /^\w{1,60}$/.test(e.type) ? e.type : "Error",
  value: cleanMessage(e.value ?? ""),
  mechanism: e.mechanism && { type: e.mechanism.type, handled: e.mechanism.handled },
  stacktrace: e.stacktrace && { frames: cleanFrames(e.stacktrace.frames ?? [], e.value ?? "") },
});

/** beforeSend: the event with only its safe parts. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const { trace, runtime, os, browser, nextjs } = event.contexts ?? {};
  const ours: string[] = Object.values(FAILURE_MESSAGES);
  const tags = Object.entries(event.tags ?? {}).filter(
    ([key, value]) => TAGS.includes(key) && (typeof value === "number" || (typeof value === "string" && SAFE_TAG.test(value))),
  );
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    environment: event.environment,
    release: event.release,
    dist: event.dist,
    sdk: event.sdk,
    debug_meta: event.debug_meta,
    fingerprint: event.fingerprint,
    sdkProcessingMetadata: event.sdkProcessingMetadata, // the SDK removes it before sending
    message: event.message && (ours.includes(event.message) ? event.message : REMOVED),
    exception: event.exception && { values: event.exception.values?.map(cleanException) },
    transaction: event.transaction?.split(" ").map((part) => (part.startsWith("/") ? cleanPath(part) : part.replace(/[^A-Z]/g, ""))).join(" "),
    request: event.request?.url ? { url: cleanUrl(event.request.url) } : undefined,
    tags: Object.fromEntries(tags),
    contexts: {
      ...(trace && { trace: { trace_id: trace.trace_id, span_id: trace.span_id } }),
      ...(runtime && { runtime: { name: runtime.name, version: runtime.version } }),
      ...(os && { os: { name: os.name, version: os.version } }),
      ...(browser && { browser: { name: browser.name, version: browser.version } }),
      ...(nextjs && {
        nextjs: {
          request_path: typeof nextjs.request_path === "string" ? cleanPath(nextjs.request_path) : undefined,
          router_path: nextjs.router_path,
          route_type: nextjs.route_type,
        },
      }),
    },
    breadcrumbs: event.breadcrumbs?.map(scrubBreadcrumb).filter((b) => b !== null),
  };
}

/** beforeBreadcrumb: only page changes and requests (address, method, status); console, clicks and the rest are dropped. */
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  const { category, timestamp, level, type, data = {} } = crumb;
  const url = (v: unknown) => (typeof v === "string" ? cleanUrl(v) : undefined);
  if (category === "navigation") return { category, timestamp, data: { from: url(data.from), to: url(data.to) } };
  if (category !== "fetch" && category !== "xhr" && category !== "http") return null;
  return { category, timestamp, level, type, data: { method: data.method ?? data["http.request.method"], url: url(data.url), status_code: data.status_code } };
}
