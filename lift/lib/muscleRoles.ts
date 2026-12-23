"use client";

import { useMemo } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useCatalogue } from "./catalogue";
import { listRoutines } from "./routines";

type Muscles = { muscle_groups: readonly string[] } | undefined;

/**
 * The muscles that count as Primary on the goals card and the summaries: the primary
 * muscles of the exercises in the user's routines. Every other muscle is Secondary.
 * Null with no routines (or none with a known exercise), where nothing is split yet.
 */
export function primaryMuscles(routines: { exercises: { exercise_id: string }[] }[], get: (id: string) => Muscles): Set<string> | null {
  const out = new Set<string>();
  for (const r of routines) for (const e of r.exercises) for (const m of get(e.exercise_id)?.muscle_groups ?? []) out.add(m);
  return out.size ? out : null;
}

/** Whether a muscle is Primary. With no split yet (null) every muscle is. */
export const isPrimary = (roles: Set<string> | null | undefined, muscle: string) => !roles || roles.has(muscle);

/** The fixed Primary set for the user's routines, so the goals card and both summaries group muscles the same way. Undefined until the routines have loaded. */
export function usePrimaryMuscles(): Set<string> | null | undefined {
  const { get } = useCatalogue();
  const routines = useLiveQuery(() => listRoutines(), []);
  return useMemo(() => routines && primaryMuscles(routines, get), [routines, get]);
}
