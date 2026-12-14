"use client";

import { useEffect, useState } from "react";
import { NoPhoto } from "./NoPhoto";

/** Flips between the start/end photos so it reads like a short animation. */
export function ExerciseDemo({ urls, alt, muscle, small }: { urls: string[]; alt: string; muscle?: string; small?: boolean }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    // Reduced motion: keep the first photo still.
    if (urls.length < 2 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((x) => (x + 1) % urls.length), small ? 1400 : 1000);
    return () => clearInterval(t);
  }, [urls.length, small]);

  if (!urls.length) {
    return <NoPhoto name={alt} muscle={muscle} className={`rounded-xl ${small ? "size-14 shrink-0" : "aspect-[4/3] w-full"}`} />;
  }
  return (
    <div className={`relative overflow-hidden rounded-xl bg-white ${small ? "size-14 shrink-0" : "aspect-[4/3] w-full"}`}>
      {urls.map((u, idx) => (
        // Only the visible frame is announced; the others are decorative.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={u}
          src={u}
          alt={idx === i ? alt : ""}
          aria-hidden={idx === i ? undefined : true}
          loading="lazy"
          className={`absolute inset-0 size-full object-cover transition-opacity duration-300 ${
            idx === i ? "opacity-100" : "opacity-0"
          }`}
        />
      ))}
    </div>
  );
}
