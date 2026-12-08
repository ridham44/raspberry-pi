import Icon, { type IconName } from "./Icon";
import { Skeleton } from "./Feedback";

/** KPI tile (dashboard style): tinted icon chip + label, big number, hint line, optional footer. */
export default function Stat({ label, value, icon, hint, highlight, loading, tone, footer }: {
  label: string; value: React.ReactNode; icon?: IconName; hint?: React.ReactNode; highlight?: boolean; loading?: boolean;
  tone?: string; footer?: React.ReactNode;
}) {
  const c = tone ?? "var(--accent)";
  return (
    <div className={`card group relative overflow-hidden p-5 transition-shadow duration-200 hover:shadow-md ${highlight ? "ring-1 ring-accent/25" : ""}`}>
      <div className="pointer-events-none absolute -right-8 -top-8 h-28 w-28 rounded-full opacity-[0.07] blur-2xl" style={{ background: c }} />
      <div className="flex items-center gap-2.5">
        {icon && (
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg" style={{ background: `color-mix(in srgb, ${c} 14%, transparent)`, color: c }}>
            <Icon name={icon} size={16} />
          </span>
        )}
        <span className="truncate text-[13px] font-medium text-muted">{label}</span>
      </div>
      {loading
        ? <Skeleton className="mt-4 h-9 w-20" />
        : <div className="num mt-3 text-[30px] font-semibold leading-none tracking-tight">{value}</div>}
      {hint && <div className="mt-2 truncate text-xs text-muted">{hint}</div>}
      {footer && <div className="mt-3">{footer}</div>}
    </div>
  );
}

/** Compact stat for use inside cards. */
export function MiniStat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "good" | "accent" }) {
  return (
    <div className="min-w-[92px] rounded-xl bg-panel px-3.5 py-2.5 ring-1 ring-line">
      <div className={`num text-2xl font-semibold tracking-tight ${tone === "good" ? "text-good" : tone === "accent" ? "text-accent" : ""}`}>{value}</div>
      <div className="mt-0.5 text-xs text-muted">{label}</div>
    </div>
  );
}
