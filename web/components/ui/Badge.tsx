import Icon, { type IconName } from "./Icon";

export type Tone = "neutral" | "accent" | "good" | "warn" | "bad" | "purple";

const tones: Record<Tone, string> = {
  neutral: "bg-subtle text-muted ring-line",
  accent: "bg-accent/10 text-accent ring-accent/25",
  good: "bg-good/10 text-good ring-good/25",
  warn: "bg-warn/10 text-warn ring-warn/25",
  bad: "bg-bad/10 text-bad ring-bad/25",
  purple: "bg-purple/10 text-purple ring-purple/25",
};
const dots: Record<Tone, string> = {
  neutral: "bg-faint", accent: "bg-accent", good: "bg-good", warn: "bg-warn", bad: "bg-bad", purple: "bg-purple",
};

export default function Badge({ tone = "neutral", dot, pulse, icon, className = "", children, title }: {
  tone?: Tone; dot?: boolean; pulse?: boolean; icon?: IconName; className?: string; children: React.ReactNode; title?: string;
}) {
  return (
    <span title={title}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${tones[tone]} ${className}`}>
      {dot && <StatusDot tone={tone} pulse={pulse} />}
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}

export function StatusDot({ tone = "neutral", pulse, size = 6 }: { tone?: Tone; pulse?: boolean; size?: number }) {
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      {pulse && <span className={`ping-soft absolute inset-0 rounded-full ${dots[tone]}`} />}
      <span className={`relative inline-flex h-full w-full rounded-full ${dots[tone]}`} />
    </span>
  );
}
