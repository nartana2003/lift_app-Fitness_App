"use client";

// Logging by photo or by words: the ways to log, the photo and Say it screens, Fix it
// and the meal's photo. The answer is always checked on Check and log before it is stored.
import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { dataUrlToBlob } from "@/lib/dataExport";
import { shrinkPhoto } from "@/lib/exerciseMedia";
import { findFoods, MAX_TEXT, type Found } from "@/lib/food/ask";
import { photoMealId } from "@/lib/food/log";
import { db } from "@/lib/offline/db";
import { fetchMealPhoto } from "@/lib/offline/mealPhotoSync";
import { appendSpoken, getRecognition, speechError, spokenText, type Recognition } from "@/lib/speech";
import { Icon, roundButton, Screen } from "./parts";

/** Opens the phone's own choice of camera or photo library. */
function PhotoInput({ className, onPhoto, children }: { className: string; onPhoto: (file: File) => void; children: React.ReactNode }) {
  return (
    <label className={`relative cursor-pointer focus-within:ring-2 focus-within:ring-accent ${className}`}>
      {children}
      <input
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onPhoto(file);
        }}
      />
    </label>
  );
}

type Ways = { onSay: () => void; onPhoto: (file: File) => void; onScan: () => void; onSearch: () => void };

function LogTiles({ onSay, onPhoto, onScan, onSearch }: Ways) {
  const tile = "card flex flex-col items-center gap-2 p-5 text-sm font-semibold";
  return (
    <div className="grid grid-cols-2 gap-2">
      <button type="button" className={tile} onClick={onSay}>
        <Icon name="mic" className="size-6" />
        Say it
      </button>
      <PhotoInput className={tile} onPhoto={onPhoto}>
        <Icon name="camera" className="size-6" />
        Photo
      </PhotoInput>
      <button type="button" className={tile} onClick={onScan}>
        <Icon name="barcode" className="size-6" />
        Barcode
      </button>
      <button type="button" className={tile} onClick={onSearch}>
        <Icon name="search" className="size-6" />
        Food database
      </button>
    </div>
  );
}

/** As on the confirmation card: focus moves into the sheet and back when it closes, and Escape closes it. */
function useSheet(close: () => void) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = sheet.current;
    (el?.querySelector<HTMLElement>("textarea") ?? el?.querySelector<HTMLElement>("button"))?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);
  return sheet;
}

/** The plus button's menu. */
export function LogMenu({ onClose, ...ways }: Ways & { onClose: () => void }) {
  const sheet = useSheet(onClose);
  return (
    <div ref={sheet} role="dialog" aria-modal="true" aria-label="Log food" className="fixed inset-0 z-[50] flex items-end bg-black/40" onClick={onClose}>
      <div className="pb-safe mx-auto w-full max-w-lg px-4" onClick={(e) => e.stopPropagation()}>
        <LogTiles {...ways} />
        <div className="flex justify-end py-4">
          <button type="button" aria-label="Close" className="grid size-14 place-items-center rounded-full bg-accent text-accent-ink" onClick={onClose}>
            <Icon name="close" className="size-6" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function MealPhoto({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    // Only a blob: address of this page ever reaches the image.
    if (!u.startsWith("blob:")) return;
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img src={url} alt="Your meal" className="max-h-56 w-full rounded-2xl object-cover" /> : null;
}

/** A logged meal's photo, brought from the server when this device does not have it. */
export function LoggedPhoto({ id }: { id: string }) {
  const blob = useLoggedPhoto(id);
  return blob ? <MealPhoto blob={blob} /> : null;
}

/** The same photo, filling its box in the logged list. Its source icon until there is one. */
export function LoggedThumb({ id, children }: { id: string; children: React.ReactNode }) {
  const blob = useLoggedPhoto(id);
  if (!blob) return children;
  // Hidden from screen readers: the row's button is named by the meal.
  return (
    <span aria-hidden className="size-full [&>img]:size-full [&>img]:rounded-none">
      <MealPhoto blob={blob} />
    </span>
  );
}

function useLoggedPhoto(id: string) {
  // A saved food logged again shows the photo it was last logged with.
  const from = useLiveQuery(() => photoMealId(id), [id]);
  const row = useLiveQuery(async () => (from ? db.meal_photos.get(from) : undefined), [from]);
  useEffect(() => {
    if (from) void fetchMealPhoto(from);
  }, [from]);
  return row?.blob;
}

/** Works out the foods in a photo, or says why it could not and offers the other ways to log. */
export function PhotoScreen({
  file,
  onRetake,
  onFound,
  onSay,
  onSearch,
  onBack,
}: {
  file: File;
  onRetake: (file: File) => void;
  onFound: (found: Found & { ok: true }, photo: Blob) => void;
  onSay: () => void;
  onSearch: () => void;
  onBack: () => void;
}) {
  const [error, setError] = useState<{ title: string; message: string; retake: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const found = useRef(onFound);
  useEffect(() => {
    found.current = onFound;
  });
  useEffect(() => {
    const stop = new AbortController();
    setError(null);
    void (async () => {
      let url: string;
      try {
        url = await shrinkPhoto(file);
      } catch {
        if (!stop.signal.aborted) setError({ title: "Could not read that photo", message: "Try another photo, or describe the meal instead.", retake: true });
        return;
      }
      if (stop.signal.aborted) return;
      const answer = await findFoods({ photo: url }, [], stop.signal);
      if (stop.signal.aborted) return;
      if (answer.ok) found.current(answer, dataUrlToBlob(url));
      else setError({ title: answer.noFood ? "No food found" : "Could not check the photo", message: answer.message, retake: answer.noFood });
    })();
    return () => stop.abort();
  }, [file, attempt]);

  return (
    <Screen
      title="Photo"
      onBack={onBack}
      footer={
        error && (
          <div className="flex w-full flex-col gap-2">
            {error.retake ? (
              <PhotoInput className="btn-primary" onPhoto={onRetake}>
                <Icon name="camera" />
                Retake
              </PhotoInput>
            ) : (
              <button type="button" className="btn-primary" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            )}
            <button type="button" className="btn-ghost" onClick={onSay}>
              <Icon name="mic" />
              Say it
            </button>
            <button type="button" className="btn-ghost" onClick={onSearch}>
              Food database
            </button>
          </div>
        )
      }
    >
      {error ? (
        <div role="alert" className="space-y-2 pt-8 text-center">
          <h3 className="text-xl font-bold">{error.title}</h3>
          <p className="text-sm text-muted">{error.message}</p>
        </div>
      ) : (
        <>
          <MealPhoto blob={file} />
          <p role="status" className="text-center text-sm text-muted">
            Looking at your photo
          </p>
        </>
      )}
    </Screen>
  );
}

/** Sends the words and resolves to why it failed, or null when it worked. */
type Send = (text: string, signal: AbortSignal) => Promise<string | null>;

/** One input bar: the button is a microphone where the browser has speech, and sends once there is text. */
function AskBar({ label, placeholder, hint, onSend }: { label: string; placeholder: string; hint: string; onSend: Send }) {
  const [text, setText] = useState("");
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => {
    setCanSpeak(getRecognition() !== null);
    return () => {
      rec.current?.stop();
      stop.current?.abort();
    };
  }, []);

  const listen = () => {
    const Ctor = getRecognition();
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = navigator.language || "en-AU";
    r.continuous = true;
    r.interimResults = true;
    // Words show as they are said, after what was already in the box.
    const before = text;
    r.onresult = (e) => setText(appendSpoken(before, spokenText(e), MAX_TEXT));
    r.onerror = (e) => setError(speechError(e.error));
    r.onend = () => setListening(false);
    rec.current = r;
    setError(null);
    try {
      r.start();
      setListening(true);
    } catch {
      setError(speechError("failed"));
    }
  };

  /** Stops the mic and ignores late words, so they cannot replace what is in the box. */
  const hush = () => {
    if (rec.current) rec.current.onresult = null;
    rec.current?.stop();
  };

  async function send() {
    if (busy || !text.trim()) return;
    hush();
    const mine = new AbortController();
    stop.current = mine;
    setBusy(true);
    setError(null);
    const failed = await onSend(text.trim(), mine.signal);
    if (mine.signal.aborted) return;
    setError(failed);
    setBusy(false);
  }

  const action = listening ? "stop" : text.trim() || !canSpeak ? "send" : "mic";
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="field flex items-end gap-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent">
        <textarea
          aria-label={label}
          rows={2}
          maxLength={MAX_TEXT}
          placeholder={placeholder}
          className="min-w-0 flex-1 resize-none bg-transparent outline-none"
          value={text}
          readOnly={busy}
          onChange={(e) => {
            hush();
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void send();
          }}
        />
        <button
          type={action === "send" ? "submit" : "button"}
          key={action}
          aria-label={action === "send" ? "Send" : action === "stop" ? "Stop listening" : "Speak"}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-accent text-accent-ink disabled:opacity-50"
          disabled={busy || (action === "send" && !text.trim())}
          onClick={action === "stop" ? () => rec.current?.stop() : action === "mic" ? listen : undefined}
        >
          <Icon name={action} />
        </button>
      </div>
      <p role="status" className="text-sm text-muted">
        {busy ? "Working it out" : listening ? "Listening" : hint}
      </p>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </form>
  );
}

export function SayIt({ onSend, onSearch, onBack }: { onSend: Send; onSearch: () => void; onBack: () => void }) {
  return (
    <Screen
      title="What did you eat?"
      onBack={onBack}
      footer={
        <button type="button" className="btn-ghost flex-1" onClick={onSearch}>
          Food database
        </button>
      }
    >
      <AskBar label="What did you eat?" placeholder="Dal and rice, one bowl" hint="Type it, or tap the microphone on your keyboard and say it." onSend={onSend} />
    </Screen>
  );
}

/** A sheet over Check and log. */
export function FixIt({ onSend, onClose }: { onSend: Send; onClose: () => void }) {
  const sheet = useSheet(onClose);
  return (
    <div ref={sheet} role="dialog" aria-modal="true" aria-label="What needs fixing?" className="fixed inset-0 z-[60] flex items-end bg-black/40" onClick={onClose}>
      <div className="pb-safe mx-auto w-full max-w-lg space-y-3 rounded-t-2xl bg-bg px-4 pt-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">What needs fixing?</h2>
          <button type="button" aria-label="Close" className={roundButton} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <AskBar label="What needs fixing?" placeholder="Type or say what to fix" hint={'Like "two cups of rice" or "no broccoli".'} onSend={onSend} />
      </div>
    </div>
  );
}
