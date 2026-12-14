"use client";

import { use, useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { ExerciseDemo } from "@/components/ExerciseDemo";
import { AddToWorkoutButton } from "@/components/AddToWorkoutButton";
import { SessionLog, ViewProgress } from "@/components/ExerciseHistory";
import { PrHistory } from "@/components/PrHistory";
import { useCatalogue } from "@/lib/catalogue";
import { renameExercise } from "@/lib/renames";
import { safeHttpUrl } from "@/components/routines/MiniWorkoutCard";
import { deleteCustomExercise, isCustomId } from "@/lib/customExercises";
import { parseLink } from "@/lib/social/oembed";
import { tiktokAppSearchUrl } from "@/lib/muscles";
import { removeExerciseMedia, saveExerciseMedia, shrinkPhoto, useExerciseMedia } from "@/lib/exerciseMedia";
import { cleanMediaVideo, hasMedia } from "@/lib/offline/remote";
import type { ExerciseMediaRow } from "@/lib/offline/db";
import { fetchLinkThumbnail } from "@/components/routines/SaveFromLink";

const PLATFORM_NAMES = { tiktok: "TikTok", youtube: "YouTube", instagram: "Instagram" } as const;

const FOCUSABLE = "input:not(:disabled), button:not(:disabled)";

/**
 * Bottom sheet dialog: closes on Escape or a tap outside, keeps Tab inside, and gives focus back on close.
 * Focus starts on the control marked `data-autofocus`, else the first one.
 */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    (ref.current?.querySelector<HTMLElement>("[data-autofocus]") ?? ref.current?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    return () => opener?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "Tab" || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const inside = ref.current.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-end" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg mx-auto card rounded-b-none p-5 pb-safe space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function CameraIcon({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  );
}

/**
 * Add, change or remove the user's own photo and video link for an exercise.
 * The photo is shrunk on the device; a TikTok or YouTube link without a photo
 * fills the picture from the post's cover when it can be fetched.
 */
function MediaSheet({ exerciseId, current, onClose }: { exerciseId: string; current: ExerciseMediaRow | undefined; onClose: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<string | null>(current?.photo ?? null);
  const [link, setLink] = useState(current?.video_url ?? "");
  const [busy, setBusy] = useState<"photo" | "save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const linkBad = link.trim() !== "" && !cleanMediaVideo(link);
  const canSave = !busy && !linkBad && (!!photo || !!link.trim());

  return (
    <Sheet title="Add photo or video" onClose={onClose}>
      <button type="button" className="btn-ghost w-full" data-autofocus disabled={!!busy} onClick={() => fileRef.current?.click()}>
        <CameraIcon className="size-5" />
        {busy === "photo" ? "Preparing photo…" : "Take or choose a photo"}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="Photo file"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy("photo");
          setError(null);
          try {
            setPhoto(await shrinkPhoto(file));
          } catch {
            setError("That photo could not be used. Try another one.");
          } finally {
            setBusy(null);
          }
        }}
      />
      {photo && (
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo} alt="Your photo" className="size-14 shrink-0 rounded-xl object-cover" />
          <span className="text-sm text-muted">Your photo</span>
        </div>
      )}
      {error && <p className="text-xs text-bad" role="alert">{error}</p>}
      <label className="block">
        <span className="block text-xs text-muted mb-1">Video link</span>
        <input
          className="field"
          inputMode="url"
          autoComplete="off"
          placeholder="TikTok, Instagram or YouTube link"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
      </label>
      {linkBad && <p className="text-xs text-bad">Paste the full link, starting with https://</p>}
      <p className="text-xs text-muted">Instagram links give no picture, so add a photo as well.</p>
      <button
        type="button"
        className="btn-primary w-full"
        disabled={!canSave}
        onClick={async () => {
          setBusy("save");
          setError(null);
          try {
            await saveExerciseMedia(exerciseId, { photo, video_url: link.trim() || null }, fetchLinkThumbnail);
            onClose();
          } catch {
            setError("Could not save. Try again.");
          } finally {
            setBusy(null);
          }
        }}
      >
        {busy === "save" ? "Saving…" : "Save"}
      </button>
      {hasMedia(current) && (
        <button
          type="button"
          className="btn-ghost w-full text-bad"
          disabled={!!busy}
          onClick={async () => {
            setBusy("remove");
            setError(null);
            try {
              await removeExerciseMedia(exerciseId);
              onClose();
            } catch {
              setError("Could not remove. Try again.");
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === "remove" ? "Removing…" : "Remove photo and video"}
        </button>
      )}
      <button type="button" className="btn-ghost w-full" onClick={onClose}>
        Cancel
      </button>
    </Sheet>
  );
}

export default function ExerciseDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ from?: string }>;
}) {
  const { id } = use(params);
  const from = searchParams ? use(searchParams).from : undefined;
  const backHref = from === "workout" ? "/workout" : "/exercises";
  const { get, loading } = useCatalogue();
  const ex = get(decodeURIComponent(id));
  const media = useExerciseMedia(decodeURIComponent(id));
  const [renaming, setRenaming] = useState(false);
  const [editingMedia, setEditingMedia] = useState(false);
  const [draft, setDraft] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [options, setOptions] = useState(false);
  const router = useRouter();
  const closeRename = useCallback(() => setRenaming(false), []);
  const closeDelete = useCallback(() => setDeleting(false), []);
  const closeMedia = useCallback(() => setEditingMedia(false), []);
  const closeOptions = useCallback(() => setOptions(false), []);

  if (loading) {
    return (
      <>
        <PageHeader title="Exercise" back={backHref} />
        <p className="text-sm text-muted" role="status">Loading exercise…</p>
      </>
    );
  }
  if (!ex) {
    return (
      <>
        <PageHeader title="Not found" back={backHref} />
        <p className="text-sm text-muted">Exercise not found. It may have been deleted.</p>
      </>
    );
  }
  const originalVideo = "video_url" in ex && typeof ex.video_url === "string" ? safeHttpUrl(ex.video_url) : null;
  const platform = originalVideo ? parseLink(originalVideo)?.platform : undefined;
  const noPicture = !ex.image_urls.length;
  // Without a picture, TikTok and Add media share a row.
  const sideBySide = noPicture && !originalVideo;
  const openRename = () => {
    setDraft(ex.name);
    setRenaming(true);
  };

  return (
    <>
      <PageHeader
        title={ex.name}
        back={backHref}
        right={
          isCustomId(ex.id) ? (
            <button
              type="button"
              aria-label="Exercise options"
              className="-my-1.5 grid size-11 shrink-0 place-items-center rounded-full bg-surface-2"
              onClick={() => setOptions(true)}
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="2" />
                <circle cx="12" cy="12" r="2" />
                <circle cx="19" cy="12" r="2" />
              </svg>
            </button>
          ) : (
            <button type="button" className="-my-1.5 min-h-11 shrink-0 rounded-full bg-surface-2 px-4 text-sm font-semibold" onClick={openRename}>
              Rename
            </button>
          )
        }
      />
      <ExerciseDemo urls={ex.image_urls} alt={ex.name} muscle={ex.muscle_groups[0]}>
        {/* null, not absent, keeps the muscle figure in its box; the add button is further down. */}
        {noPicture ? null : (
          <button
            type="button"
            aria-label="Change photo or video"
            className="absolute right-2 bottom-2 grid size-11 place-items-center rounded-full border border-border bg-surface text-text"
            onClick={() => setEditingMedia(true)}
          >
            <CameraIcon className="size-5" />
          </button>
        )}
      </ExerciseDemo>

      {/* Both labels share a width so the chips line up. */}
      <div className="flex flex-wrap items-center gap-2 mt-3" role="group" aria-label="Primary muscles">
        <span className="w-18 text-xs text-muted">Primary</span>
        {ex.muscle_groups.map((m) => (
          <span key={m} className="chip-on">{m}</span>
        ))}
      </div>
      {/* Secondary muscles count as half a set on Progress; no row when there are none. */}
      {ex.secondary_groups.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 mt-2" role="group" aria-label="Secondary muscles">
          <span className="w-18 text-xs text-muted">Secondary</span>
          {ex.secondary_groups.map((m) => (
            <span key={m} className="chip text-muted">{m}</span>
          ))}
        </div>
      )}

      <AddToWorkoutButton exerciseId={ex.id} />

      {/* The user's own video link, or a custom exercise saved from one: only http(s) links are shown. */}
      {originalVideo && (
        <a href={originalVideo} target="_blank" rel="noopener noreferrer" className="btn-ghost w-full mt-2">
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 5.5v13l10.5-6.5z" />
          </svg>
          {platform ? `Watch original ${PLATFORM_NAMES[platform]} video` : "Watch the original video"}
        </a>
      )}

      {/* One wrapper for both layouts, so the add button stays the same element when a video link appears. */}
      <div className={sideBySide ? "grid grid-cols-2 gap-2 mt-2" : undefined}>
        {!originalVideo && (
          <a
            href={ex.tiktok_url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={sideBySide ? "Watch on TikTok" : undefined}
            className={sideBySide ? "btn-ghost" : "btn-ghost w-full mt-2"}
            onClick={(e) => {
              // Phones: try the TikTok app first; if this page stays in front, open the web search.
              if (!/iPhone|iPad|Android/i.test(navigator.userAgent)) return;
              e.preventDefault();
              window.location.href = tiktokAppSearchUrl(ex.name);
              window.setTimeout(() => {
                if (document.visibilityState === "visible") window.open(ex.tiktok_url, "_blank", "noopener,noreferrer");
              }, 1500);
            }}
          >
            <svg viewBox="0 0 24 24" className="size-5" fill="currentColor">
              <path d="M16.6 5.82A4.28 4.28 0 0115.54 3h-3.09v12.4a2.59 2.59 0 01-2.59 2.5 2.6 2.6 0 01-2.59-2.6 2.6 2.6 0 013.4-2.47V9.67a5.68 5.68 0 00-.81-.06 5.69 5.69 0 105.69 5.69V9.01a7.34 7.34 0 004.3 1.38V7.3a4.3 4.3 0 01-3.25-1.48z" />
            </svg>
            {sideBySide ? "TikTok" : "Watch on TikTok"}
          </a>
        )}
        {noPicture && (
          <button
            type="button"
            aria-label={sideBySide ? "Add photo or video" : undefined}
            className={sideBySide ? "btn-ghost" : "btn-ghost w-full mt-2"}
            onClick={() => setEditingMedia(true)}
          >
            <CameraIcon className="size-5" />
            {sideBySide ? "Add media" : "Add photo or video"}
          </button>
        )}
      </div>

      <PrHistory exerciseId={ex.id} />

      <SessionLog exerciseId={ex.id} />

      <ViewProgress exerciseId={ex.id} />

      {options && (
        <Sheet title="Exercise options" onClose={closeOptions}>
          <button
            type="button"
            className="btn-ghost w-full"
            onClick={() => {
              setOptions(false);
              openRename();
            }}
          >
            Rename
          </button>
          <button
            type="button"
            className="btn-ghost w-full text-bad"
            onClick={() => {
              setOptions(false);
              setDeleting(true);
            }}
          >
            Delete exercise
          </button>
          <button type="button" className="btn-ghost w-full" onClick={closeOptions}>
            Cancel
          </button>
        </Sheet>
      )}

      {deleting && (
        <Sheet title={`Delete ${ex.name}?`} onClose={closeDelete}>
          <p className="text-xs text-muted">It is removed from your exercises. This cannot be undone.</p>
          <button
            type="button"
            className="btn-ghost w-full text-bad"
            onClick={async () => {
              await deleteCustomExercise(ex.id);
              router.replace("/exercises");
            }}
          >
            Delete
          </button>
          {/* Start on Cancel so Enter or Space never deletes by accident. */}
          <button type="button" className="btn-ghost w-full" data-autofocus onClick={closeDelete}>
            Cancel
          </button>
        </Sheet>
      )}

      {editingMedia && <MediaSheet exerciseId={ex.id} current={media} onClose={closeMedia} />}

      {renaming && (
        <Sheet title="Rename exercise" onClose={closeRename}>
          <input
            className="field"
            aria-label="Exercise name"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === "Enter" && draft.trim()) {
                await renameExercise(ex.id, draft);
                setRenaming(false);
              }
            }}
          />
          <p className="text-xs text-muted">{ex.original_name ? `Original: ${ex.original_name}` : "Only the name changes."}</p>
          {ex.original_name && (
            <button
              type="button"
              className="btn-ghost w-full"
              onClick={async () => {
                await renameExercise(ex.id, null);
                setRenaming(false);
              }}
            >
              Reset to original
            </button>
          )}
          <button
            type="button"
            className="btn-primary w-full"
            disabled={!draft.trim()}
            onClick={async () => {
              await renameExercise(ex.id, draft);
              setRenaming(false);
            }}
          >
            Save name
          </button>
          <button type="button" className="btn-ghost w-full" onClick={closeRename}>
            Cancel
          </button>
        </Sheet>
      )}
    </>
  );
}
