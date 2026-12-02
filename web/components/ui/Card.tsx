import Icon, { type IconName } from "./Icon";

export function Card({ className = "", children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={`card ${className}`}>{children}</div>;
}

/** Card title row: icon + title (+ count) + description on the left, actions on the right. */
export function CardHeader({ title, description, icon, count, actions, className = "" }: {
  title: React.ReactNode; description?: React.ReactNode; icon?: IconName; count?: number | string;
  actions?: React.ReactNode; className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-start gap-x-4 gap-y-3 px-5 pt-4 pb-3 ${className}`}>
      <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-3">
        {icon && (
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-subtle text-muted">
            <Icon name={icon} size={16} />
          </span>
        )}
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
            {title}
            {count != null && (
              <span className="num rounded-md bg-subtle px-1.5 py-0.5 text-xs font-medium text-muted ring-1 ring-line ring-inset">{count}</span>
            )}
          </h2>
          {description && <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardBody({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <div className={`px-5 pb-5 ${className}`}>{children}</div>;
}

/** Table area inside a card: edge-to-edge, scrolls horizontally (and vertically when maxHeight is set). */
export function TableWrap({ children, maxHeight, minWidth }: { children: React.ReactNode; maxHeight?: string; minWidth?: number }) {
  return (
    <div className={`scroll-panel overflow-auto border-t border-line ${maxHeight ?? ""}`}>
      <div style={minWidth ? { minWidth } : undefined}>{children}</div>
    </div>
  );
}
