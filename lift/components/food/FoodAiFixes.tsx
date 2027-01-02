"use client";

// What the user corrects in the meals the AI logs (lib/food/fixes.ts), this month
// beside last month.
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { mealsBetween } from "@/lib/food/log";
import { monthBefore, summariseFixes, type FixKind } from "@/lib/food/fixes";
import { useCoachAccess } from "@/lib/useCoachAccess";
import { useToday } from "@/lib/useToday";
import { LoggedThumb } from "./AskFood";
import { Icon, Ring, Screen } from "./parts";

const KINDS: { kind: FixKind; label: string; icon: "pencil" | "close" | "plus" }[] = [
  { kind: "amount", label: "Amount", icon: "pencil" },
  { kind: "food", label: "Wrong food", icon: "close" },
  { kind: "missed", label: "Missed", icon: "plus" },
];

export function FoodAiFixes() {
  const router = useRouter();
  const allowed = useCoachAccess();
  const today = useToday();
  const month = today.slice(0, 7);
  const before = monthBefore(month);
  const meals = useLiveQuery(() => mealsBetween(`${before}-01`, `${month}-31`), [month, before]);
  const now = meals && summariseFixes(meals, month);
  const last = meals && summariseFixes(meals, before);
  const all = now ? now.counts.amount + now.counts.food + now.counts.missed : 0;

  return (
    <Screen title="Food AI fixes" onBack={() => router.push("/profile")}>
      {!allowed ? (
        <p className="pt-8 text-center text-sm text-muted">This is not available on this account.</p>
      ) : now && last ? (
        <>
          <div className="card flex items-center justify-between gap-3 p-5">
            <div>
              <p className="text-4xl font-bold">{now.fixed}</p>
              <p className="mt-1 text-sm text-muted">
                of {now.meals} AI {now.meals === 1 ? "meal" : "meals"} fixed this month
              </p>
              <p className="mt-1 text-xs text-muted">{last.meals ? `Last month: ${last.fixed} of ${last.meals}` : "Nothing from last month yet"}</p>
            </div>
            <Ring fraction={now.meals ? now.fixed / now.meals : 0} size={88} stroke={8} round>
              <span className="text-sm font-bold">{now.meals ? Math.round((now.fixed / now.meals) * 100) : 0}%</span>
            </Ring>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {KINDS.map(({ kind, label, icon }) => (
              <div key={kind} className="card flex flex-col items-center gap-2 p-3">
                <div className="self-start">
                  <p className="text-lg font-bold">{now.counts[kind]}</p>
                  <p className="text-xs text-muted">{label}</p>
                </div>
                <Ring fraction={all ? now.counts[kind] / all : 0} size={68} stroke={6} round>
                  <Icon name={icon} />
                </Ring>
              </div>
            ))}
          </div>
          {now.top.length > 0 ? (
            <>
              <h3 className="pt-2 font-bold">Fixed most</h3>
              <ul className="space-y-2">
                {now.top.map((t) => (
                  <li key={t.key} className="card flex min-h-[88px] overflow-hidden">
                    <span className="grid w-24 shrink-0 place-items-center bg-surface-2">
                      <LoggedThumb id={t.mealId}>
                        <Icon name="camera" className="size-6" />
                      </LoggedThumb>
                    </span>
                    <span className="min-w-0 flex-1 p-3">
                      <span className="flex justify-between gap-2">
                        <span className="text-sm font-bold">{t.title}</span>
                        <span className="shrink-0 text-xs text-muted">{t.times === 1 ? "1 time" : `${t.times} times`}</span>
                      </span>
                      <span className="mt-1 block text-xs text-muted">{t.line}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-sm text-muted">{now.meals ? "Nothing fixed this month." : "Meals you log by photo or by words will count here."}</p>
          )}
          <p className="text-xs text-muted">A meal you did not fix is not always right.</p>
        </>
      ) : null}
    </Screen>
  );
}
