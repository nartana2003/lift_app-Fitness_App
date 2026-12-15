"use client";

import { useRef, useState, type ReactNode } from "react";
import { fetchLinkDetails, fetchLinkThumbnail } from "@/components/routines/SaveFromLink";
import { loadCatalogue } from "@/lib/catalogue";
import { createCustomExercise, updateCustomExercise } from "@/lib/customExercises";
import { saveExerciseMedia, shrinkPhoto } from "@/lib/exerciseMedia";
import { guessExerciseWithAi, type ExerciseGuess, type PartialGuess } from "@/lib/exerciseGuess";
import { EQUIPMENT, MUSCLE_GROUPS, type MuscleGroup } from "@/lib/muscles";

type Details = ExerciseGuess & { touched: boolean };
type Row = "type" | "primary" | "secondary" | "equipment";

const BLANK: Details = { category: "strength", primary: [], secondary: [], equipment: "Machine/Cable", touched: false };
const TYPES = [
  ["strength", "Strength"],
  ["cardio", "Cardio"],
] as const;

const toggle = (list: MuscleGroup[], m: MuscleGroup) => (list.includes(m) ? list.filter((x) => x !== m) : [...list, m]);

/** The form for an exercise the catalogue doesn't have. Calls `onCreated` with the new exercise id. */
export function NewExerciseForm({ onCreated }: { onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [details, setDetails] = useState<Details>(BLANK);
  // The name the auto-fill last ran on, and what it found.
  const [checked, setChecked] = useState("");
  const [suggestion, setSuggestion] = useState<PartialGuess | null>(null);
  // The name being looked up right now (catalogue, then AI), for the busy note.
  const [guessing, setGuessing] = useState("");
  const [open, setOpen] = useState<Row | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [video, setVideo] = useState("");
  const [busy, setBusy] = useState(false);
  // Set when the exercise was saved but its photo was not: Create then retries the photo only.
  const [savedId, setSavedId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const creating = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // The name as typed right now, for the async steps below.
  const latestName = useRef("");
  // Bumped by every change the user makes to type, muscles or equipment.
  const edits = useRef(0);

  // Fill type, muscles and equipment from the name (catalogue, then AI, then
  // keyword rules), unless the user has changed any of them. A type or
  // equipment the guess leaves out keeps its current value. An answer that
  // arrives after the name or a field changed is not applied.
  async function autofill(text: string) {
    const n = text.trim();
    if (n === checked) return;
    const before = edits.current;
    setGuessing(n);
    let guess: PartialGuess | null = null;
    if (n) {
      const catalogue = (await loadCatalogue().catch(() => null))?.list ?? [];
      if (latestName.current.trim() === n) guess = await guessExerciseWithAi(n, catalogue);
    }
    setGuessing((g) => (g === n ? "" : g));
    if (latestName.current.trim() !== n) return; // typed on while it looked
    setChecked(n);
    setSuggestion(guess);
    if (n && edits.current === before) setDetails((d) => (d.touched ? d : guess ? { ...d, ...guess, touched: false } : BLANK));
  }

  const edit = (change: Partial<ExerciseGuess>) => {
    edits.current++;
    setDetails((d) => ({ ...d, ...change, touched: true }));
  };

  async function create() {
    if (creating.current) return; // a second tap before the first one is saved
    creating.current = true;
    setBusy(true);
    setSaveError(false);
    try {
      const link = video.trim();
      const input = {
        name,
        category: details.category,
        muscle_groups: details.primary,
        secondary_groups: details.secondary,
        equipment: details.equipment,
        video_url: link || undefined,
        thumbnail_url: link ? await fetchLinkThumbnail(link) : null,
        instructions: [],
      };
      // A retry after a failed photo save updates the exercise already saved, with any edits since.
      // If it was deleted meanwhile (here or on another device), it is made again.
      const id = ((savedId && (await updateCustomExercise(savedId, input))) || (await createCustomExercise(input))).id;
      // Kept as the exercise's own photo, so it can be changed or removed on its page.
      if (photo) {
        try {
          await saveExerciseMedia(id, { photo, video_url: null }, fetchLinkThumbnail);
        } catch {
          setSavedId(id);
          setSaveError(true);
          return;
        }
      }
      onCreated(id);
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  const { category, primary, secondary, equipment, touched } = details;
  const rows: [Row, string, string, ReactNode][] = [
    [
      "type",
      "Type",
      category === "cardio" ? "Cardio" : "Strength",
      <div key="type" className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
        {TYPES.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={category === value}
            className={`rounded-[9px] p-2.5 text-sm font-semibold ${category === value ? "bg-accent text-accent-ink" : ""}`}
            onClick={() => edit({ category: value })}
          >
            {label}
          </button>
        ))}
      </div>,
    ],
    [
      "primary",
      "Primary muscles",
      primary.join(", ") || "Choose",
      <div key="primary" className="flex flex-wrap gap-1.5">
        {MUSCLE_GROUPS.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={primary.includes(m)}
            className={primary.includes(m) ? "chip-on text-xs" : "chip text-xs"}
            onClick={() => {
              const next = toggle(primary, m);
              // A primary muscle is never also secondary.
              edit({ primary: next, secondary: secondary.filter((x) => !next.includes(x)) });
            }}
          >
            {m}
          </button>
        ))}
      </div>,
    ],
    [
      "secondary",
      "Secondary muscles",
      secondary.join(", ") || "None",
      <div key="secondary" className="flex flex-wrap gap-1.5">
        {MUSCLE_GROUPS.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={secondary.includes(m)}
            disabled={primary.includes(m)}
            className={`${secondary.includes(m) ? "chip-on" : "chip"} text-xs disabled:opacity-35`}
            onClick={() => edit({ secondary: toggle(secondary, m) })}
          >
            {m}
          </button>
        ))}
      </div>,
    ],
    [
      "equipment",
      "Equipment",
      equipment,
      <div key="equipment" className="flex flex-wrap gap-1.5">
        {EQUIPMENT.map((e) => (
          <button key={e} type="button" aria-pressed={equipment === e} className={equipment === e ? "chip-on text-xs" : "chip text-xs"} onClick={() => edit({ equipment: e })}>
            {e}
          </button>
        ))}
      </div>,
    ],
  ];

  return (
    <>
      <label className="block mb-4">
        <span className="block text-xs text-muted mb-1">Name</span>
        <input
          className="field"
          placeholder="e.g. Lever Hip Abduction"
          value={name}
          onChange={(e) => {
            latestName.current = e.target.value;
            setName(e.target.value);
          }}
          onBlur={(e) => void autofill(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </label>

      {guessing && guessing === name.trim() && (
        <p className="text-xs text-muted -mt-2 mb-4" role="status">
          Checking the name…
        </p>
      )}

      {!guessing && checked && name.trim() && (touched ? suggestion : true) && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted -mt-2 mb-4" role="status">
          {touched ? (
            <>
              Edited by you.
              <button type="button" className="underline py-2 -my-2" onClick={() => setDetails((d) => ({ ...d, ...suggestion!, touched: false }))}>
                Use suggestion
              </button>
            </>
          ) : suggestion ? (
            "Filled in from the name. Tap anything to change it."
          ) : (
            "Could not tell from the name. Pick below."
          )}
        </p>
      )}

      <div className="mb-4 overflow-hidden rounded-2xl border border-border">
        {rows.map(([key, label, value, chips], i) => (
          <div key={key} className={i > 0 ? "border-t border-border" : ""}>
            <button
              type="button"
              aria-expanded={open === key}
              className="flex min-h-12 w-full items-center justify-between gap-3 p-3 text-left text-sm"
              onClick={() => setOpen(open === key ? null : key)}
            >
              <span className="flex-none text-muted">{label}</span>
              <span className="min-w-0 text-right font-semibold">{value}</span>
            </button>
            {open === key && <div className="px-3 pb-3">{chips}</div>}
          </div>
        ))}
      </div>

      <div className="mb-4">
        <span className="block text-xs text-muted mb-1.5">Photo (optional)</span>
        <button
          type="button"
          className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border p-3 text-left disabled:opacity-50"
          disabled={photoBusy}
          onClick={() => {
            if (!photo) return fileRef.current?.click();
            setPhoto(null);
            setSaveError(false);
          }}
        >
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo} alt="Your photo" className="size-14 flex-none rounded-xl object-cover" />
          ) : (
            <span className="grid size-14 flex-none place-items-center rounded-xl bg-surface-2">
              <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                <circle cx="12" cy="13" r="3.5" />
              </svg>
            </span>
          )}
          <span>
            <b className="block text-sm">{photoBusy ? "Preparing photo…" : photo ? "Photo added" : "Add photo"}</b>
            <small className="text-xs text-muted">{photoBusy ? "One moment" : photo ? "Tap to remove" : "Take one or choose from library"}</small>
          </span>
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
            setPhotoError(false);
            setPhotoBusy(true);
            try {
              setPhoto(await shrinkPhoto(file));
            } catch {
              setPhotoError(true);
            } finally {
              setPhotoBusy(false);
            }
          }}
        />
        {photoError && <p className="text-xs text-bad mt-1.5" role="alert">That photo could not be used. Try another one.</p>}
      </div>

      <label className="block mb-4">
        <span className="block text-xs text-muted mb-1">Video link (optional)</span>
        <input
          className="field"
          inputMode="url"
          placeholder="TikTok, Instagram or YouTube link"
          value={video}
          onChange={(e) => setVideo(e.target.value)}
          onBlur={async () => {
            // Prefill an empty name from the post title, then auto-fill from it.
            if (name.trim() || !video.trim()) return;
            const title = (await fetchLinkDetails(video.trim()))?.title?.slice(0, 60);
            if (!title || latestName.current.trim()) return;
            latestName.current = title;
            setName(title);
            void autofill(title);
          }}
        />
      </label>

      <button className="btn-primary w-full" disabled={busy || photoBusy || !name.trim() || primary.length === 0} onClick={create}>
        {busy ? "Creating…" : "Create exercise"}
      </button>
      {saveError && (
        <p className="text-sm text-warn mt-2 text-center" role="alert">
          The exercise is saved, but its photo is not. Tap Create exercise to try again (your changes are kept), or remove the photo to go on.
        </p>
      )}
      {primary.length === 0 && <p className="text-xs text-muted mt-2 text-center">Pick at least one primary muscle.</p>}
    </>
  );
}
