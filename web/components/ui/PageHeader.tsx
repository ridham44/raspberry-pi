import Icon, { type IconName } from "./Icon";

/** Page hero (same look as the dashboard): soft accent glow, optional eyebrow and icon, title + description on
    the left, actions on the right, and a row of status chips below. */
export default function PageHeader({ title, description, actions, meta, eyebrow, icon }: {
  title: string; description?: React.ReactNode; actions?: React.ReactNode; meta?: React.ReactNode;
  eyebrow?: React.ReactNode; icon?: IconName;
}) {
  return (
    <header className="card relative overflow-hidden px-6 py-6 sm:px-8">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60rem_20rem_at_0%_0%,color-mix(in_srgb,var(--accent)_10%,transparent),transparent)]" />
      <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-accent/10 blur-3xl" />
      <div className="relative flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="flex min-w-0 max-w-3xl items-start gap-4">
          {icon && (
            <span className="mt-1 hidden h-11 w-11 shrink-0 place-items-center rounded-xl bg-accent text-accent-fg shadow-sm sm:grid">
              <Icon name={icon} size={20} />
            </span>
          )}
          <div className="min-w-0">
            {eyebrow && <p className="text-[13px] font-medium text-accent">{eyebrow}</p>}
            <h1 className={`${eyebrow ? "mt-1" : ""} text-[26px] font-semibold leading-tight tracking-tight`}>{title}</h1>
            {description && <p className="mt-1.5 text-sm leading-relaxed text-muted">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {meta && <div className="relative mt-5 flex flex-wrap items-center gap-2">{meta}</div>}
    </header>
  );
}
