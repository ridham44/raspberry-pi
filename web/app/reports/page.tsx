"use client";
import { useCallback, useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";

type Meta = { id: string; created_at: string; trigger: "schedule" | "manual"; kind: string; from: string; to: string;
  status: "ok" | "failed" | "no_data"; title: string; summary: string; rooms: string[]; model?: string; cost_usd?: number | null };
type Room = { minutes_observed: number; people_avg: number; people_peak: number; room_occupied_pct: number;
  activity_pct: Record<string, number>; posture_pct: Record<string, number>; talking_pct: number; avg_fps: number };
type Report = Meta & { markdown: string; stats?: Record<string, Room>; tokens_in?: number; tokens_out?: number };
type Status = { at: string; model: string; rooms_now: string[]; next_report: string } | null;

const time = (s: string) => new Date(s).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const date = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

/** Minimal, safe Markdown: headings, bullets, numbered lists, **bold**, paragraphs. Text is never injected as HTML. */
function Md({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith("**") && p.endsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : <span key={i}>{p.replace(/\*([^*]+)\*/g, "$1")}</span>);
  const out: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const L = list.ordered ? "ol" : "ul";
    out.push(<L key={out.length} className={`ml-5 space-y-1 ${list.ordered ? "list-decimal" : "list-disc"}`}>
      {list.items.map((x, i) => <li key={i}>{inline(x)}</li>)}</L>);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const b = line.match(/^\s*[-*•]\s+(.*)/), n = line.match(/^\s*\d+[.)]\s+(.*)/), h = line.match(/^(#{1,4})\s+(.*)/);
    if (b || n) {
      const ordered = !!n;
      if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; }
      list.items.push((b ?? n)![1]);
      continue;
    }
    flush();
    if (h) out.push(<h3 key={out.length} className={`${h[1].length <= 2 ? "text-base" : "text-sm"} mt-5 font-semibold first:mt-0`}>{inline(h[2])}</h3>);
    else if (line.trim()) out.push(<p key={out.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="space-y-2.5 text-sm leading-relaxed">{out}</div>;
}

export default function ReportsPage() {
  const toast = useToast();
  const [list, setList] = useState<Meta[] | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [pending, setPending] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [rep, setRep] = useState<Report | null>(null);
  const [asked, setAsked] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    const r = await fetch("/api/ai-reports", { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    setList(j.reports); setStatus(j.status); setPending(j.pending);
    setSel((s) => s ?? j.reports?.[0]?.id ?? null);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, asked ? 5000 : 30000), n = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(t); clearInterval(n); };
  }, [load, asked]);

  useEffect(() => {
    if (!sel) return;
    setRep(null);
    fetch(`/api/ai-reports?id=${sel}`, { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then(setRep);
  }, [sel]);

  // a newly finished manual report opens by itself
  useEffect(() => {
    if (!asked || !list?.length) return;
    const top = list[0];
    if (top.trigger === "manual" && new Date(top.created_at).getTime() > asked - 5000) {
      setAsked(null); setSel(top.id); toast("success", "New AI report ready");
    } else if (now - asked > 180e3) { setAsked(null); toast("info", "The report is taking longer than usual", "Is the PC running?"); }
  }, [list, asked, now, toast]);

  const generate = async (window: "30m" | "today") => {
    const r = await fetch("/api/ai-reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ window }) });
    if (!r.ok) { toast("error", "Could not ask for a report"); return; }
    setAsked(Date.now()); toast("info", "Generating report…", "This takes about 30–60 seconds.");
  };

  const online = !!status && now - new Date(status.at).getTime() < 3 * 60e3;

  return (
    <div className="space-y-6">
      <PageHeader title="AI reports"
        description="Organisational-behaviour reports written by AI from the live camera analysis. Team and room level only: no individuals, no images."
        actions={<>
          <Button variant="outline" size="sm" icon="calendar" disabled={!!asked} onClick={() => generate("today")}>Today so far</Button>
          <Button size="sm" icon="spark" loading={!!asked} onClick={() => generate("30m")}>Generate now</Button>
        </>}
        meta={<>
          <MetaChip tone={online ? undefined : "bad"}><Icon name={online ? "cpu" : "wifiOff"} size={13} />
            {online ? `Reporter on PC · ${status!.rooms_now.length ? status!.rooms_now.join(", ") : "no AI camera on"}` : "Reporter offline"}</MetaChip>
          {online && <MetaChip><Icon name="clock" size={13} />Next automatic report {status!.next_report}</MetaChip>}
          {pending > 0 && <MetaChip><Spinner size={11} />{pending} request{pending > 1 ? "s" : ""} waiting</MetaChip>}
        </>} />

      <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
        <div className="card max-h-[75vh] overflow-y-auto p-1.5">
          {list === null ? <div className="grid place-items-center py-10"><Spinner /></div>
            : list.length === 0 ? <p className="px-4 py-8 text-sm text-muted">No reports yet. The first one is made at the next half hour, or press Generate now.</p>
            : list.map((m) => (
              <button key={m.id} type="button" onClick={() => setSel(m.id)}
                className={`block w-full rounded-lg px-3 py-2.5 text-left transition ${sel === m.id ? "bg-accent/10 ring-1 ring-accent/40" : "hover:bg-subtle/70"}`}>
                <div className="flex items-center gap-2 text-[11px] text-muted">
                  <span>{date(m.from)} · {time(m.from)}–{time(m.to)}</span>
                  {m.trigger === "manual" && <span className="rounded bg-subtle px-1">on demand</span>}
                  {m.status !== "ok" && <span className="rounded bg-subtle px-1">{m.status === "no_data" ? "no data" : "failed"}</span>}
                </div>
                <p className="mt-0.5 text-sm font-medium leading-snug">{m.title}</p>
                {m.rooms?.length > 0 && <p className="mt-0.5 truncate text-xs text-muted">{m.rooms.join(", ")}</p>}
              </button>
            ))}
        </div>

        <div className="card min-h-[300px] px-6 py-5">
          {!sel ? <p className="text-sm text-muted">Select a report.</p>
            : !rep ? <div className="grid place-items-center py-16"><Spinner /></div>
            : (
              <article className="space-y-4">
                <header className="space-y-1 border-b border-line pb-4">
                  <p className="text-xs text-muted">{date(rep.from)} · {time(rep.from)}–{time(rep.to)} IST · {rep.kind} · {rep.trigger === "manual" ? "generated on demand" : "automatic"}</p>
                  <h2 className="text-lg font-semibold">{rep.title}</h2>
                  {rep.summary && <p className="text-sm text-muted">{rep.summary}</p>}
                </header>
                {rep.stats && Object.keys(rep.stats).length > 0 && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {Object.entries(rep.stats).map(([room, s]) => (
                      <div key={room} className="rounded-lg border border-line px-3.5 py-3 text-xs">
                        <p className="mb-1.5 text-sm font-medium">{room}</p>
                        <p className="text-muted">{s.minutes_observed} min observed · avg {s.people_avg} people (peak {s.people_peak}) · occupied {s.room_occupied_pct}%</p>
                        <div className="mt-2 space-y-1">
                          {Object.entries(s.activity_pct).slice(0, 5).map(([k, v]) => (
                            <div key={k} className="flex items-center gap-2">
                              <span className="w-32 shrink-0 truncate">{k}</span>
                              <span className="h-1.5 flex-1 overflow-hidden rounded bg-subtle"><span className="block h-full rounded bg-accent" style={{ width: `${v}%` }} /></span>
                              <span className="w-10 text-right tabular-nums text-muted">{v}%</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {rep.markdown ? <Md text={rep.markdown} /> : rep.status !== "ok" && <p className="text-sm text-muted">{rep.summary}</p>}
                <footer className="border-t border-line pt-3 text-[11px] text-muted">
                  Written by {rep.model ?? "AI"} from camera estimates{rep.cost_usd != null ? ` · cost $${rep.cost_usd.toFixed(3)}` : ""}.
                  Camera-based numbers can be wrong (people hidden or off-camera, posture or activity misread). Use as a conversation starter, never to judge individuals.
                </footer>
              </article>
            )}
        </div>
      </div>
    </div>
  );
}
