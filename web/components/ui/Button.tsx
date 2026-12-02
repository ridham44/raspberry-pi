import Icon, { type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "destructive";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

const base =
  "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-[9px] font-medium " +
  "transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out " +
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--ring)] " +
  "active:translate-y-px disabled:pointer-events-none disabled:opacity-45";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-fg shadow-sm hover:bg-accent-hover",
  secondary: "bg-subtle text-fg border border-line hover:bg-line/70 hover:border-line-strong",
  outline: "bg-panel text-fg border border-line-strong shadow-sm hover:bg-subtle",
  ghost: "text-muted hover:bg-subtle hover:text-fg",
  destructive: "bg-bad text-white shadow-sm hover:brightness-110",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[13px]",
  md: "h-9 px-3.5 text-sm",
  lg: "h-11 px-5 text-[15px]",
  icon: "h-9 w-9",
};

export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "md", extra = "") {
  return `${base} ${variants[variant]} ${sizes[size]} ${extra}`;
}

export function Spinner({ size = 14, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={`animate-spin ${className}`} aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

type Common = { variant?: ButtonVariant; size?: ButtonSize; icon?: IconName; iconRight?: IconName; loading?: boolean };

export default function Button({ variant = "primary", size = "md", icon, iconRight, loading, className = "", children, disabled, ...rest }:
  Common & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const is = size === "sm" ? 14 : 16;
  return (
    <button type="button" {...rest} disabled={disabled || loading} aria-busy={loading || undefined}
      className={buttonClass(variant, size, className)}>
      {loading ? <Spinner size={is} /> : icon && <Icon name={icon} size={is} />}
      {children}
      {iconRight && !loading && <Icon name={iconRight} size={is} />}
    </button>
  );
}

/** Same look as Button, for links and downloads. */
export function ButtonLink({ variant = "primary", size = "md", icon, iconRight, className = "", children, ...rest }:
  Common & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const is = size === "sm" ? 14 : 16;
  return (
    <a {...rest} className={buttonClass(variant, size, className)}>
      {icon && <Icon name={icon} size={is} />}
      {children}
      {iconRight && <Icon name={iconRight} size={is} />}
    </a>
  );
}
