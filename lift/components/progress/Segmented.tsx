"use client";

/** Pill-style segmented control. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  fill = false,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  /** Full width, with equal buttons. */
  fill?: boolean;
  /** What the buttons choose, for screen readers. */
  label?: string;
}) {
  return (
    <div role={label ? "group" : undefined} aria-label={label} className={`${fill ? "flex" : "inline-flex"} rounded-xl bg-surface-2 border border-border p-1 gap-1`}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`${fill ? "min-h-11 flex-1 " : ""}rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            o.value === value ? "bg-accent text-accent-ink shadow-sm" : "text-muted"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
