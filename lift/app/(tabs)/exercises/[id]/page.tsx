"use client";

import { use, useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { ExerciseDemo } from "@/components/ExerciseDemo";
import { AddToWorkoutButton } from "@/components/AddToWorkoutButton";
import { ExerciseHistory, SessionLog } from "@/components/ExerciseHistory";
import { PrHistory } from "@/components/PrHistory";
import { useCatalogue } from "@/lib/catalogue";
import { renameExercise } from "@/lib/renames";
import { safeHttpUrl } from "@/components/routines/MiniWorkoutCard";
import { deleteCustomExercise, isCustomId } from "@/lib/customExercises";
import { parseLink } from "@/lib/social/oembed";
import { tiktokAppSearchUrl } from "@/lib/muscles";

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
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [deleting, setDeleting] = useState(false);
  const router = useRouter();
  const closeRename = useCallback(() => setRenaming(false), []);
  const closeDelete = useCallback(() => setDeleting(false), []);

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

  return (
    <>
      <PageHeader
        title={ex.name}
        back={backHref}
        right={
          <button
            type="button"
            className="-my-1.5 min-h-11 shrink-0 rounded-full bg-surface-2 px-4 text-sm font-semibold"
            onClick={() => {
              setDraft(ex.name);
              setRenaming(true);
            }}
          >
            Rename
          </button>
        }
      />
      {ex.original_name && <p className="text-xs text-muted -mt-2 mb-2">Originally &ldquo;{ex.original_name}&rdquo;</p>}
      {/* No photos (custom exercises): skip the empty grey box. */}
      {ex.image_urls.length > 0 && <ExerciseDemo urls={ex.image_urls} alt={ex.name} />}

      <div className="flex flex-wrap gap-2 mt-3">
        {ex.muscle_groups.map((m) => (
          <span key={m} className="chip-on">{m}</span>
        ))}
        <span className="chip text-muted">{ex.equipment}</span>
      </div>
      {/* Secondary muscles count as half a set on Progress; no row when there are none. */}
      {ex.secondary_groups.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 mt-2" role="group" aria-label="Secondary muscles">
          <span className="text-xs text-muted">Secondary</span>
          {ex.secondary_groups.map((m) => (
            <span key={m} className="chip text-muted">{m}</span>
          ))}
        </div>
      )}

      <AddToWorkoutButton exerciseId={ex.id} />

      {/* Custom exercises saved from a video link: only http(s) links are shown. */}
      {originalVideo && (
        <a href={originalVideo} target="_blank" rel="noopener noreferrer" className="btn-ghost w-full mt-2">
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 5.5v13l10.5-6.5z" />
          </svg>
          {platform ? `Watch original ${PLATFORM_NAMES[platform]} video` : "Watch the original video"}
        </a>
      )}

      {!originalVideo && (
        <a
          href={ex.tiktok_url}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-ghost w-full mt-2"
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
          Watch on TikTok
        </a>
      )}

      <ExerciseHistory exerciseId={ex.id} />

      <PrHistory exerciseId={ex.id} />

      <SessionLog exerciseId={ex.id} />

      {isCustomId(ex.id) && (
        <button type="button" className="btn-ghost w-full mt-4 text-bad" onClick={() => setDeleting(true)}>
          Delete exercise
        </button>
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
          <p className="text-xs text-muted">Only the name changes. The photos, muscles and history stay the same, and search still finds it by its original name.</p>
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
          {ex.original_name && (
            <button
              type="button"
              className="btn-ghost w-full"
              onClick={async () => {
                await renameExercise(ex.id, null);
                setRenaming(false);
              }}
            >
              Reset to &ldquo;{ex.original_name}&rdquo;
            </button>
          )}
          <button type="button" className="btn-ghost w-full" onClick={closeRename}>
            Cancel
          </button>
        </Sheet>
      )}
    </>
  );
}
