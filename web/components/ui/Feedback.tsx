import Icon, { type IconName } from "./Icon";

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} />;
}

/** Friendly "nothing here" block with an icon, a title and an optional hint/action. */
export function EmptyState({ icon = "info", title, description, action, compact }: {
  icon?: IconName; title: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode; compact?: boolean;
}) {
  return (
    <div className={`flex flex-col items-center justify-center text-center ${compact ? "px-4 py-8" : "px-6 py-12"}`}>
      <span className="grid h-10 w-10 place-items-center rounded-xl border border-line bg-subtle text-faint">
        <Icon name={icon} size={18} />
      </span>
      <p className="mt-3 text-sm font-medium">{title}</p>
      {description && <p className="mt-1 max-w-md text-[13px] leading-relaxed text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Inline banner for errors / warnings / info inside a page. */
export function Alert({ tone = "warn", title, children, icon }: {
  tone?: "warn" | "bad" | "info" | "good"; title?: React.ReactNode; children?: React.ReactNode; icon?: IconName;
}) {
  const t = {
    warn: "border-warn/30 bg-warn/[0.07] text-warn", bad: "border-bad/30 bg-bad/[0.07] text-bad",
    info: "border-accent/30 bg-accent/[0.06] text-accent", good: "border-good/30 bg-good/[0.07] text-good",
  }[tone];
  return (
    <div role={tone === "bad" ? "alert" : "status"} className={`flex gap-3 rounded-xl border px-4 py-3 text-sm ${t}`}>
      <Icon name={icon ?? (tone === "good" ? "checkCircle" : tone === "info" ? "info" : "alert")} size={18} className="mt-px" />
      <div className="min-w-0">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={`${title ? "mt-0.5" : ""} text-fg/80`}>{children}</div>}
      </div>
    </div>
  );
}
