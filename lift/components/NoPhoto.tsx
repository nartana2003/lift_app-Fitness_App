import { GROUP_MAP } from "@/lib/bodyMap";
import type { MuscleGroup } from "@/lib/muscles";
import { MuscleIcon } from "./MuscleIcon";

/** Stands in for a missing exercise picture: the figure for its first muscle group, else a plain tile. */
export function NoPhoto({ name, muscle, className }: { name: string; muscle?: string; className: string }) {
  return (
    <div role="img" aria-label={name ? `No photo of ${name}` : "No photo"} className={`flex items-center justify-center overflow-hidden bg-surface-2 ${className}`}>
      {muscle && muscle in GROUP_MAP && <MuscleIcon muscle={muscle as MuscleGroup} className="h-[90%]" />}
    </div>
  );
}
