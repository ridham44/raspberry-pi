"use client";
import { useEffect, useState } from "react";
import { supabase, DEVICE, type Visit } from "@/lib/supabase";
import { dur, time } from "@/lib/format";
import PageHeader from "@/components/ui/PageHeader";
import Stat from "@/components/ui/Stat";
import { Card, CardHeader, TableWrap } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";

export default function VisitsPage() {
  const [day, setDay] = useState(() => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10));
  const [rows, setRows] = useState<Visit[]>([]);
  const [now, setNow] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const toast = useToast();

  useEffect(() => {
    const start = new Date(`${day}T00:00:00+05:30`).toISOString();
    const end = new Date(new Date(start).getTime() + 86400e3).toISOString();
    setLoading(true);
    const load = () => supabase.from("visits").select("*").eq("device_id", DEVICE)
      .gte("in_time", start).lt("in_time", end).order("in_time", { ascending: false }).limit(500)
      .then(({ data }) => { setRows((data as Visit[]) ?? []); setLoading(false); });
    load();
    const ch = supabase.channel("visits-page").on("postgres_changes",
      { event: "*", schema: "public", table: "visits", filter: `device_id=eq.${DEVICE}` }, load).subscribe();
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => { supabase.removeChannel(ch); clearInterval(t); };
  }, [day]);

  const done = rows.filter((r) => r.duration_s != null);
  const avg = done.length ? done.reduce((a, r) => a + (r.duration_s ?? 0), 0) / done.length : null;
  const insideNow = rows.filter((r) => r.status === "inside").length;
  const longest = done.length ? Math.max(...done.map((r) => r.duration_s ?? 0)) : null;
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

  function csv() {
    const head = "visit,in_time,out_time,duration_s,door_in,door_out,status\n";
    const body = rows.map((r) => [r.id, r.in_time, r.out_time ?? "", r.duration_s ?? "", r.door_in ?? "", r.door_out ?? "", r.status].join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([head + body], { type: "text/csv" }));
    a.download = `visits_${day}.csv`; a.click();
    toast("success", "CSV downloaded", `${rows.length} visits · visits_${day}.csv`);
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Visits" icon="door" eyebrow="Entry and exit log" description="Every visit to the cabin, with entry and exit times."
        actions={<>
          <label className="sr-only" htmlFor="day">Day</label>
          <input id="day" type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} className="field num" />
          {day !== today && <Button variant="ghost" onClick={() => setDay(today)}>Today</Button>}
          <Button variant="outline" icon="download" onClick={csv} disabled={rows.length === 0}>Download CSV</Button>
        </>} />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Visits" value={rows.length} icon="door" highlight loading={loading} />
        <Stat label="Average time inside" value={dur(avg)} icon="clock" tone="var(--series-3)" loading={loading} />
        <Stat label="Longest visit" value={dur(longest)} icon="peak" tone="var(--series-2)" loading={loading} />
        <Stat label="Inside now" value={insideNow} icon="users" tone="var(--series-4)" loading={loading} />
      </div>

      <Card className="overflow-hidden">
        <CardHeader title="Visit log" icon="calendar" count={rows.length || undefined}
          description={new Date(`${day}T12:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} />
        {loading ? (
          <div className="space-y-2 px-5 pb-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-9" />)}</div>
        ) : rows.length === 0 ? (
          <EmptyState icon="door" title="No visits on this day" description="Pick another date, or check back once people come in." />
        ) : (
          <TableWrap minWidth={640}>
            <table className="data-table">
              <thead><tr>
                <th>Visit</th><th>In</th><th>Out</th><th>Entry → exit</th><th className="r">Time inside</th><th className="r">Status</th></tr></thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.id}>
                    <td className="num font-medium">#{v.source === "frame" ? v.track_id : v.id}</td>
                    <td className="num">{time(v.in_time)}</td>
                    <td className="num">{time(v.out_time)}</td>
                    <td className="text-muted">{v.door_in ?? "–"} → {v.door_out ?? "…"}</td>
                    <td className="num r font-medium">{v.status === "inside" ? dur((now - new Date(v.in_time).getTime()) / 1000) : dur(v.duration_s)}</td>
                    <td className="r">{v.status === "inside" ? <Badge tone="good" dot>Inside</Badge> : <Badge>Left</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
