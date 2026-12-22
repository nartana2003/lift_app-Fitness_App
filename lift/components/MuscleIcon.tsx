"use client";

import Model from "react-body-highlighter";
import { bodyMapData, GROUP_MAP, INTENSITY_COLORS, roleMapData } from "@/lib/bodyMap";
import type { MuscleGroup } from "@/lib/muscles";

const BODY = "#d1d5db";

/** Small body figure with one muscle group highlighted (front or back, whichever shows it). */
export function MuscleIcon({ muscle, className = "h-12" }: { muscle: MuscleGroup; className?: string }) {
  const { view } = GROUP_MAP[muscle];
  return (
    <span className={`block ${className}`} style={{ aspectRatio: "1 / 2" }} aria-hidden>
      <Model
        type={view}
        // Theme tokens, so the figure also reads on the dark theme.
        bodyColor="var(--body)"
        highlightedColors={["var(--accent)"]}
        data={bodyMapData({ [muscle]: 1 }, view)}
        style={{ width: "100%", height: "100%" }}
      />
    </span>
  );
}

/** Front + back body maps, shaded by sets per muscle group, against its weekly target when `targets` is given. */
export function BodyMap({ setsByGroup, targets, className = "h-56" }: { setsByGroup: Record<string, number>; targets?: Partial<Record<string, number>>; className?: string }) {
  return (
    <div className="flex items-start justify-center gap-4">
      {(["anterior", "posterior"] as const).map((view) => (
        <div key={view} className="text-center">
          <span className={`block ${className}`} style={{ aspectRatio: "1 / 2" }}>
            <Model
              type={view}
              bodyColor={BODY}
              highlightedColors={INTENSITY_COLORS}
              data={bodyMapData(setsByGroup, view, targets)}
              style={{ width: "100%", height: "100%" }}
            />
          </span>
          <p className="text-[11px] text-muted mt-1">{view === "anterior" ? "Front" : "Back"}</p>
        </div>
      ))}
    </div>
  );
}

/** The square of the 100 x 200 figure to show, so the muscle fills a small picture: [left, top, size]. */
const UPPER = [14, 12, 72];
const THIGHS = [18, 80, 64];
const CROP: Partial<Record<MuscleGroup, number[]>> = {
  "Lower back": [14, 30, 72],
  Forearms: [0, 20, 100],
  Quads: THIGHS,
  Hamstrings: THIGHS,
  Glutes: THIGHS,
  "Hips/Adductors/Abductors": THIGHS,
  Calves: [18, 130, 64],
  Neck: [22, 0, 56],
};

/** A close-up of one muscle group, in black, or grey when it was only a second muscle. */
export function MuscleThumb({ muscle, secondary = false }: { muscle: MuscleGroup; secondary?: boolean }) {
  const { view } = GROUP_MAP[muscle];
  const [left, top, size] = CROP[muscle] ?? UPPER;
  const pct = (n: number) => `${(n / size) * 100}%`;
  return (
    <span className="relative block size-10 shrink-0 overflow-hidden" aria-hidden>
      <span className="absolute" style={{ left: pct(-left), top: pct(-top), width: pct(100), height: pct(200) }}>
        <Model
          type={view}
          bodyColor="var(--body)"
          highlightedColors={[secondary ? "var(--muted)" : "var(--accent)"]}
          data={roleMapData([], [muscle], view)}
          style={{ width: "100%", height: "100%" }}
        />
      </span>
    </span>
  );
}

/** Front and back figures: primary muscles in black, muscles only worked as a second one in grey. */
export function RoleMap({ primary, secondary }: { primary: readonly string[]; secondary: readonly string[] }) {
  return (
    <div>
      <div className="flex justify-center gap-3" role="img" aria-label={`Muscles trained. Primary: ${primary.join(", ") || "none"}. Secondary: ${secondary.join(", ") || "none"}.`}>
        {(["anterior", "posterior"] as const).map((view) => (
          <span key={view} className="block h-[250px] w-[125px]">
            <Model
              type={view}
              bodyColor="var(--body)"
              highlightedColors={["var(--muted)", "var(--accent)"]}
              data={roleMapData(primary, secondary, view)}
              style={{ width: "100%", height: "100%" }}
            />
          </span>
        ))}
      </div>
      <div className="mx-1 mt-1 flex gap-4 text-[11px] text-muted">
        <span className="flex items-center gap-1.5"><span className="size-[11px] rounded-[3px] bg-accent" />Primary</span>
        <span className="flex items-center gap-1.5"><span className="size-[11px] rounded-[3px] bg-muted" />Secondary</span>
      </div>
    </div>
  );
}
