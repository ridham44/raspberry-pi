"use client";

/** Tab-like switch for a small set of options (filters). */
export default function Segmented<T extends string>({ value, onChange, options, label }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-[10px] border border-line bg-subtle p-0.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} role="tab" aria-selected={on} type="button" onClick={() => onChange(o.value)}
            className={`h-7 rounded-lg px-3 text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
              on ? "bg-panel text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg"}`}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
