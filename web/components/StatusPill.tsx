import { ago, time } from "@/lib/format";
import { StatusDot } from "@/components/ui/Badge";

/** "Online · updated 3s ago" / "Offline · last seen 5m ago (14:02)" - same everywhere. */
export default function StatusPill({ online, lastMs, now, label = "Camera" }: {
  online: boolean; lastMs: number; now: number; label?: string;
}) {
  const iso = lastMs ? new Date(lastMs).toISOString() : null;
  return (
    <span className={`inline-flex max-w-full flex-wrap items-center gap-x-2 rounded-full border px-3 py-1 text-[13px] ${
      online ? "border-good/25 bg-good/[0.07]" : "border-bad/25 bg-bad/[0.07]"}`}>
      <StatusDot tone={online ? "good" : "bad"} pulse={online} size={7} />
      <span className={`font-medium ${online ? "text-good" : "text-bad"}`}>{label} {online ? "online" : "offline"}</span>
      <span className="text-muted">
        · {online ? "updated" : "last seen"} {ago(iso, now)}{!online && lastMs > 0 && ` (${time(iso)})`}
      </span>
    </span>
  );
}

/** Small grey fact chip next to the status (fps, temperature, mode...). */
export function MetaChip({ children, tone, title }: { children: React.ReactNode; tone?: "bad" | "warn"; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] ${
      tone === "bad" ? "border-bad/25 bg-bad/[0.07] font-medium text-bad"
        : tone === "warn" ? "border-warn/25 bg-warn/[0.07] text-warn" : "border-line bg-panel text-muted"}`}>
      {children}
    </span>
  );
}
