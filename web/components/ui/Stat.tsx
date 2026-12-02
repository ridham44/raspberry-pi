import Icon, { type IconName } from "./Icon";
import { Skeleton } from "./Feedback";

/** KPI tile: label + big number, optional icon and hint line. */
export default function Stat({ label, value, icon, hint, highlight, loading }: {
  label: string; value: React.ReactNode; icon?: IconName; hint?: React.ReactNode; highlight?: boolean; loading?: boolean;
}) {
  return (
    <div className={`card relative overflow-hidden p-4 sm:p-5 ${highlight ? "ring-1 ring-accent/20" : ""}`}>
      {highlight && <div className="absolute inset-x-0 top-0 h-0.5 bg-accent" />}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-muted">{label}</span>
        {icon && (
          <span className={`grid h-7 w-7 place-items-center rounded-lg ${highlight ? "bg-accent/10 text-accent" : "bg-subtle text-faint"}`}>
            <Icon name={icon} size={15} />
          </span>
        )}
      </div>
      {loading
        ? <Skeleton className="mt-3 h-9 w-16" />
        : <div className="num mt-2 text-3xl font-semibold tracking-tight sm:text-[34px]">{value}</div>}
      {hint && <div className="mt-1 truncate text-xs text-muted">{hint}</div>}
    </div>
  );
}

/** Compact stat for use inside cards. */
export function MiniStat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "good" | "accent" }) {
  return (
    <div className="min-w-[92px] rounded-xl border border-line bg-subtle/60 px-3.5 py-2.5">
      <div className={`num text-2xl font-semibold tracking-tight ${tone === "good" ? "text-good" : tone === "accent" ? "text-accent" : ""}`}>{value}</div>
      <div className="mt-0.5 text-xs text-muted">{label}</div>
    </div>
  );
}
