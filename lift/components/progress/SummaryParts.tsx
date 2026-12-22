// Small pieces shared by the summary screens.

/** "1 workout", "3 workouts". */
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function Section({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[14px] border border-border bg-surface p-3">
      <h2 className="mb-1 font-bold">{title}</h2>
      {children}
    </section>
  );
}

const TURN = { right: "", left: "rotate-180", down: "rotate-90", up: "-rotate-90" };

export function Chevron({ to = "right", className = "size-[18px]" }: { to?: keyof typeof TURN; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`shrink-0 ${TURN[to]} ${className}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}
