// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The rest alert has to survive a locked phone or another app in front:
// permission is asked at the first rest, silent audio keeps the page alive, and the notification
// is loud (renotify, not silent) and cleared when the user comes back.
let restTimer: typeof import("../restTimer").restTimer;
let alarmWav: typeof import("../restTimer").alarmWav;
let useRestTimer: typeof import("../restTimer").useRestTimer;
const play = vi.fn<() => Promise<void>>(async () => {});
const pause = vi.fn();
const requestPermission = vi.fn(async () => "granted");
const show = vi.fn(async () => {});
const close = vi.fn();
let visibility: DocumentVisibilityState = "visible";

const notes: number[] = [];
/** Notes stopped early (cancelled) rather than at their scheduled end. */
let cancelled = 0;
/** The module keeps one audio context for its life, so every test shares this state. */
let ctxState = "running";
class FakeAudioContext {
  currentTime = 0;
  get state() {
    return ctxState;
  }
  destination = {};
  resume = async () => {};
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: () => ({}) };
  }
  createOscillator() {
    return {
      frequency: { value: 0 },
      connect: () => ({ connect: () => ({}) }),
      start: (t: number) => notes.push(t),
      stop: (t?: number) => {
        if (t === undefined) cancelled++;
      },
    };
  }
}

const srcs: string[] = [];
// The module reuses one element for every rest, so the tests reach the latest one here.
const audios: FakeAudio[] = [];
class FakeAudio {
  loop = false;
  paused = true;
  ended = false;
  currentTime = 0;
  onended: (() => void) | null = null;
  onpause: (() => void) | null = null;
  constructor() {
    audios.push(this);
  }
  set src(v: string) {
    srcs.push(v);
    this.currentTime = 0;
    this.ended = false;
  }
  play = () => {
    this.paused = false;
    return play();
  };
  pause = () => {
    this.paused = true;
    pause();
  };
}

const el = () => audios[audios.length - 1];

/** What the phone does when another app takes the audio: the element pauses and fires "pause". */
function interrupt() {
  el().paused = true;
  el().onpause?.();
}

function setup(permission: string) {
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("MediaMetadata", class {});
  vi.stubGlobal("Notification", { permission, requestPermission });
  vi.stubGlobal("navigator", {
    mediaSession: { metadata: "unset" },
    serviceWorker: { ready: Promise.resolve({ showNotification: show, getNotifications: async () => [{ close }] }) },
  });
  let n = 0;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => `blob:alarm-${++n}` });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
}

beforeEach(async () => {
  vi.useFakeTimers();
  visibility = "visible";
  for (const m of [play, pause, requestPermission, show, close]) m.mockClear();
  play.mockImplementation(async () => {});
  srcs.length = 0;
  notes.length = 0;
  cancelled = 0;
  ctxState = "running";
  ({ restTimer, alarmWav, useRestTimer } = await import("../restTimer"));
});

afterEach(() => {
  cleanup();
  restTimer.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("rest timer in the background", () => {
  it("asks for notification permission the first time a rest starts", () => {
    setup("default");
    restTimer.start(60);
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("does not ask again once permission is decided", () => {
    setup("granted");
    restTimer.start(60);
    setup("denied");
    restTimer.start(60);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("plays the whole rest as one audio file, so no page timer is needed to sound the alarm", () => {
    setup("granted");
    restTimer.start(60);
    expect(play).toHaveBeenCalledTimes(1);
    expect(srcs).toEqual(["blob:alarm-1"]);
    // The file carries the alarm, so the chime is not also queued.
    expect(notes).toHaveLength(0);
  });

  it("stops the audio on skip", () => {
    setup("granted");
    restTimer.start(60);
    const before = pause.mock.calls.length;
    restTimer.stop();
    expect(pause.mock.calls.length).toBeGreaterThan(before);
  });

  it("builds a new file for the new end time when time is added", () => {
    setup("granted");
    restTimer.start(10);
    const before = pause.mock.calls.length;
    restTimer.add(30);
    expect(play).toHaveBeenCalledTimes(2);
    expect(srcs).toEqual(["blob:alarm-1", "blob:alarm-2"]);
    expect(pause.mock.calls.length).toBeGreaterThan(before); // the first file is stopped
  });

  it("queues the chime on the audio clock when the phone blocks playback", async () => {
    setup("granted");
    play.mockRejectedValue(new Error("NotAllowedError"));
    restTimer.start(30);
    await vi.advanceTimersByTimeAsync(0);
    expect(notes).toHaveLength(12);
  });

  it("uses the chime for a rest too long to render as a file", () => {
    setup("granted");
    restTimer.start(1200);
    expect(play).not.toHaveBeenCalled();
    expect(notes).toHaveLength(12);
  });

  it("shows a notification that sounds and vibrates when hidden at the end", async () => {
    setup("granted");
    visibility = "hidden";
    restTimer.start(5);
    await vi.advanceTimersByTimeAsync(6000);
    expect(show).toHaveBeenCalledWith("Rest over", expect.objectContaining({ tag: "lift-rest", renotify: true, silent: false, vibrate: [200, 100, 200], requireInteraction: true }));
  });

  it("clears the notification when the user comes back to the app", async () => {
    setup("granted");
    restTimer.start(60);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalled();
  });

  it("still works when the browser has no audio element or notifications", () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("Audio", undefined);
    expect(() => {
      restTimer.start(5);
      restTimer.add(5);
      restTimer.stop();
    }).not.toThrow();
  });
});

describe("rest timer sound with other audio playing (iPhone, YouTube in the background)", () => {
  it("sets the audio session to mix with other audio when the browser has one", () => {
    setup("granted");
    const audioSession = { type: "auto" };
    vi.stubGlobal("navigator", { ...navigator, audioSession });
    restTimer.start(60);
    expect(audioSession.type).toBe("transient");
  });

  it("still plays the file when the browser has no audio session", () => {
    setup("granted");
    expect(() => restTimer.start(60)).not.toThrow();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("queues the chime for the time left when the file is paused before the rest ends", async () => {
    setup("granted");
    restTimer.start(60);
    await vi.advanceTimersByTimeAsync(20_000);
    interrupt();
    expect(notes).toHaveLength(12);
    expect(notes[0]).toBeCloseTo(40, 0);
  });

  it("unloads the paused file when it queues the chime, so a later resume cannot sound the alarm late", async () => {
    setup("granted");
    restTimer.start(60);
    await vi.advanceTimersByTimeAsync(20_000);
    const before = pause.mock.calls.length;
    interrupt();
    expect(pause.mock.calls.length).toBeGreaterThan(before);
    expect(el().onpause).toBeNull();
    // The phone resumes the element later: no second chime is queued.
    el().onpause?.();
    expect(notes).toHaveLength(12);
  });

  it("does not play two chimes on resume when the pause queued one on a context that was not running", async () => {
    setup("granted");
    restTimer.start(10);
    renderHook(() => useRestTimer());
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    ctxState = "suspended";
    interrupt();
    expect(notes).toHaveLength(12);
    await act(() => vi.advanceTimersByTimeAsync(6_500));
    // The first set is cancelled before the chime at 0 is played.
    expect(cancelled).toBe(12);
    expect(notes).toHaveLength(24);
  });

  it("plays the chime now at 0 when the queued one is stuck on an interrupted audio clock", async () => {
    setup("granted");
    restTimer.start(10);
    renderHook(() => useRestTimer());
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    interrupt(); // queued on a running clock
    expect(notes).toHaveLength(12);
    ctxState = "interrupted"; // then the phone froze the clock
    await act(() => vi.advanceTimersByTimeAsync(6_500));
    expect(cancelled).toBe(12);
    expect(notes).toHaveLength(24);
    expect(notes[12]).toBe(0);
  });

  it("does not replace a file that reaches the alarm when the audio context is suspended", async () => {
    setup("granted");
    restTimer.start(10);
    renderHook(() => useRestTimer());
    ctxState = "suspended";
    el().currentTime = 10;
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(notes).toHaveLength(0);
  });

  it("does not chime again at 0 when the file already played to its end while page timers were frozen", async () => {
    setup("granted");
    restTimer.start(10);
    renderHook(() => useRestTimer());
    el().onended?.();
    ctxState = "suspended";
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(notes).toHaveLength(0);
  });

  it("ignores a pause from its own stop, and the pause that comes with the natural end", async () => {
    setup("granted");
    restTimer.start(60);
    restTimer.stop();
    el().onpause?.();
    restTimer.start(5);
    await vi.advanceTimersByTimeAsync(9_500);
    el().ended = true;
    interrupt();
    expect(notes).toHaveLength(0);
  });

  it("ignores a late pause event once a new file is playing (time added)", () => {
    setup("granted");
    restTimer.start(30);
    const stale = el().onpause;
    restTimer.add(15);
    stale?.call(el());
    el().onpause?.();
    expect(notes).toHaveLength(0);
  });

  it("does not queue a second chime when a replaced file's play is aborted", async () => {
    setup("granted");
    let reject!: (e: Error) => void;
    play.mockImplementationOnce(() => new Promise<void>((_, r) => (reject = r)));
    restTimer.start(30);
    restTimer.add(15);
    reject(new Error("AbortError"));
    await vi.advanceTimersByTimeAsync(0);
    expect(notes).toHaveLength(0);
  });

  it("plays the chime at 0 when the file was paused without a pause event", async () => {
    setup("granted");
    restTimer.start(5);
    renderHook(() => useRestTimer());
    el().paused = true;
    await act(() => vi.advanceTimersByTimeAsync(5_500));
    expect(notes).toHaveLength(12);
    expect(notes[0]).toBe(0);
  });

  it("plays the chime at 0 when the file is playing but held back well short of the alarm", async () => {
    setup("granted");
    restTimer.start(10);
    renderHook(() => useRestTimer());
    el().currentTime = 3;
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(notes).toHaveLength(12);
    expect(pause).toHaveBeenCalled(); // the late file is stopped so the alarm does not sound twice
  });

  it("plays no extra chime at 0 when the file reaches the alarm normally", async () => {
    setup("granted");
    restTimer.start(10);
    renderHook(() => useRestTimer());
    el().currentTime = 10;
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(notes).toHaveLength(0);
  });

  it("plays no second chime at 0 when the chime was already queued after an interruption", async () => {
    setup("granted");
    restTimer.start(10);
    renderHook(() => useRestTimer());
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    interrupt();
    await act(() => vi.advanceTimersByTimeAsync(6_500));
    expect(notes).toHaveLength(12);
  });
});

describe("alarmWav", () => {
  it("is a valid 8-bit mono WAV with silence for the rest, then the alarm", () => {
    const b = alarmWav(2);
    const text = (o: number, n: number) => String.fromCharCode(...b.slice(o, o + n));
    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 8)).toBe("WAVEfmt ");
    expect(text(36, 4)).toBe("data");
    expect(b.length).toBe(44 + 6 * 8000);
    const dv = new DataView(b.buffer);
    expect(dv.getUint32(4, true)).toBe(b.length - 8);
    expect(dv.getUint32(40, true)).toBe(6 * 8000);
    expect(dv.getUint32(24, true)).toBe(8000);
    const silence = b.slice(44, 44 + 2 * 8000);
    expect(silence.every((v) => v === 128)).toBe(true);
    const alarm = b.slice(44 + 2 * 8000);
    expect(alarm.some((v) => v !== 128)).toBe(true);
    // The alarm is 12 notes in four bursts: sound in each burst, gaps between.
    const loud = (from: number, to: number) => alarm.slice(Math.round(from * 8000), Math.round(to * 8000)).some((v) => Math.abs(v - 128) > 40);
    expect([0, 0.9, 1.8, 2.7].every((t) => loud(t, t + 0.5))).toBe(true);
    expect(loud(0.7, 0.88)).toBe(false);
  });

  it("is just the alarm when there is no rest left", () => {
    expect(alarmWav(0).length).toBe(44 + 4 * 8000);
  });
});
