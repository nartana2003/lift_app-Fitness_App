"use client";

import { useId } from "react";
import Link from "next/link";
import { resizeAvatar, setAvatar } from "@/lib/avatar";

/**
 * The profile photo (or the name's initial) with its camera badge to change it and a
 * Remove photo button. With `href` the photo opens that screen; without, it opens the picker.
 */
export function ProfileAvatar({
  avatar,
  name,
  loaded,
  href,
  className,
  onError,
}: {
  avatar: string | null;
  name: string;
  /** Empty until loaded, so the initial never flashes before the photo or the real name. */
  loaded: boolean;
  href?: string;
  /** Size and initial type size of the circle. */
  className: string;
  onError: (msg: string) => void;
}) {
  const inputId = useId();
  const circle = `${className} rounded-full bg-accent text-accent-ink grid place-items-center font-bold shrink-0 overflow-hidden cursor-pointer`;
  const face = !loaded ? null : avatar ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={avatar} alt="Profile picture" className="size-full object-cover" />
  ) : (
    (name.trim()[0] ?? "L").toUpperCase()
  );

  return (
    <div data-testid="profile-avatar" className="relative shrink-0">
      {href ? (
        // The Edit button is the keyboard and screen reader stop for this; the photo is a larger tap target for the same screen.
        <Link href={href} tabIndex={-1} aria-hidden className={circle}>
          {face}
        </Link>
      ) : (
        <label htmlFor={inputId} className={circle}>
          {face}
        </label>
      )}
      {/* The badge is 24px; an invisible area below and to its sides makes the tap target 44px
          without covering the middle of the photo (which opens Edit profile on the Profile tab)
          or reaching the name beside it. */}
      <label className="absolute -bottom-1 -right-1 size-6 rounded-full bg-white text-black border border-black grid place-items-center cursor-pointer before:absolute before:-left-3.5 before:-right-2 before:-top-0.5 before:-bottom-5 before:content-[''] focus-within:ring-2 focus-within:ring-offset-2">
        <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
          <circle cx="12" cy="13" r="3.5" />
        </svg>
        <input
          id={inputId}
          type="file"
          accept="image/*"
          className="sr-only"
          aria-label="Change profile picture"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            try {
              await setAvatar(await resizeAvatar(f));
            } catch {
              onError("Could not use that picture");
            }
          }}
        />
      </label>
      {loaded && avatar && (
        <button
          type="button"
          aria-label="Remove photo"
          title="Remove photo"
          className="absolute -top-1 -right-1 size-6 rounded-full bg-white text-black border border-black grid place-items-center"
          onClick={() => setAvatar(null)}
        >
          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </div>
  );
}
