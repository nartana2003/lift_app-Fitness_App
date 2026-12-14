"use client";

import { useEffect, useState, type ReactNode } from "react";
import { NoPhoto } from "./NoPhoto";

/**
 * Flips between the start/end photos so it reads like a short animation.
 * `children` (controls such as a camera button) sit inside the picture box:
 * over the photo, or under the muscle figure when there is no photo.
 * Passing null keeps that box and figure size with nothing under it.
 */
export function ExerciseDemo({ urls, alt, muscle, small, children }: { urls: string[]; alt: string; muscle?: string; small?: boolean; children?: ReactNode }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    // Reduced motion: keep the first photo still.
    if (urls.length < 2 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((x) => (x + 1) % urls.length), small ? 1400 : 1000);
    return () => clearInterval(t);
  }, [urls.length, small]);

  if (!urls.length && children !== undefined) {
    return (
      <div className={`flex flex-col items-center justify-center gap-2 overflow-hidden rounded-xl bg-surface-2 ${small ? "size-14 shrink-0" : "aspect-[4/3] w-full"}`}>
        <NoPhoto name={alt} muscle={muscle} className="h-[70%] w-full" />
        {children}
      </div>
    );
  }
  if (!urls.length) {
    return <NoPhoto name={alt} muscle={muscle} className={`rounded-xl ${small ? "size-14 shrink-0" : "aspect-[4/3] w-full"}`} />;
  }
  // The list can shrink (a picture of the user's own replaces two frames): stay on a frame that exists.
  const shown = i % urls.length;
  return (
    <div className={`relative overflow-hidden rounded-xl bg-white ${small ? "size-14 shrink-0" : "aspect-[4/3] w-full"}`}>
      {urls.map((u, idx) => (
        // Only the visible frame is announced; the others are decorative.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={u}
          src={u}
          alt={idx === shown ? alt : ""}
          aria-hidden={idx === shown ? undefined : true}
          loading="lazy"
          className={`absolute inset-0 size-full object-cover transition-opacity duration-300 ${
            idx === shown ? "opacity-100" : "opacity-0"
          }`}
        />
      ))}
      {children}
    </div>
  );
}
