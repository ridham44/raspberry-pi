"use client";
import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { supabase, DEVICE } from "@/lib/supabase";
import { dur } from "@/lib/format";
import PageHeader from "@/components/ui/PageHeader";
import Stat from "@/components/ui/Stat";
import { Card, CardHeader, CardBody, TableWrap } from "@/components/ui/Card";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";

type Day = { day: string; ins: number; outs: number; visits: number | null; avg_duration_s: number | null };
type Hour = { hour: string; ins: number; outs: number };

const axis = { fontSize: 12, fill: "var(--muted)" };

function Legend() {
  return (
    <div className="flex items-center gap-4 text-xs text-muted">
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: "var(--series-1)" }} />In</span>
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: "var(--series-neutral)" }} />Out</span>
    </div>
  );
}

function Chart({ data, interval }: { data: { label: string; In: number; Out: number }[]; interval?: number }) {
  return (
    <div className="h-64 sm:h-72">
      <ResponsiveContainer>
        <BarChart data={data} barGap={2} margin={{ top: 8, right: 4, bottom: 0, left: -8 }}>
          <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" tick={axis} interval={interval} tickLine={false} axisLine={{ stroke: "var(--line)" }} />
          <YAxis tick={axis} allowDecimals={false} width={36} tickLine={false} axisLine={false} />
          <Tooltip cursor={{ fill: "var(--subtle)" }}
            contentStyle={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 12, boxShadow: "var(--shadow-lg)", fontSize: 13, padding: "8px 12px" }}
            labelStyle={{ color: "var(--fg)", fontWeight: 600, marginBottom: 4 }} itemStyle={{ color: "var(--fg)" }} />
          <Bar dataKey="In" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
          <Bar dataKey="Out" fill="var(--series-neutral)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function HistoryPage() {
  const [days, setDays] = useState<Day[]>([]);
  const [hours, setHours] = useState<Hour[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    Promise.all([
      supabase.from("daily_stats").select("day,ins,outs,visits,avg_duration_s").eq("device_id", DEVICE)
        .order("day", { ascending: false }).limit(30).then(({ data }) => setDays(((data as Day[]) ?? []).reverse())),
      supabase.from("hourly_stats").select("hour,ins,outs").eq("device_id", DEVICE)
        .gte("hour", `${today}T00:00:00`).order("hour").then(({ data }) => setHours((data as Hour[]) ?? [])),
    ]).finally(() => setLoading(false));
  }, []);

  const hourData = Array.from({ length: 24 }, (_, h) => {
    const r = hours.find((x) => new Date(x.hour).getHours() === h || x.hour.slice(11, 13) === String(h).padStart(2, "0"));
    return { label: `${String(h).padStart(2, "0")}:00`, In: r?.ins ?? 0, Out: r?.outs ?? 0 };
  });
  const dayData = days.map((d) => ({ label: d.day.slice(5), In: d.ins, Out: d.outs }));

  const todayIns = hourData.reduce((a, h) => a + h.In, 0);
  const busiest = hourData.reduce((b, h) => (h.In > b.In ? h : b), hourData[0]);
  const totalVisits = days.reduce((a, d) => a + (d.visits ?? 0), 0);
  const withAvg = days.filter((d) => d.avg_duration_s != null);
  const avgStay = withAvg.length ? withAvg.reduce((a, d) => a + (d.avg_duration_s ?? 0), 0) / withAvg.length : null;

  return (
    <div className="space-y-6">
      <PageHeader title="History" icon="chart" eyebrow="Trends" description="Entries and exits over time: today by hour and the last 30 days." />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Entries today" value={todayIns} icon="door" highlight loading={loading} />
        <Stat label="Busiest hour today" value={busiest && busiest.In > 0 ? busiest.label : "–"} icon="clock" tone="var(--series-2)" loading={loading}
          hint={busiest && busiest.In > 0 ? `${busiest.In} entries` : "No entries yet"} />
        <Stat label="Visits · 30 days" value={totalVisits} icon="users" tone="var(--series-3)" loading={loading} hint={`${days.length} day${days.length === 1 ? "" : "s"} with data`} />
        <Stat label="Average stay" value={dur(avgStay)} icon="peak" tone="var(--series-4)" loading={loading} hint="Across the last 30 days" />
      </div>

      <Card>
        <CardHeader title="Today by hour" icon="clock" description="People entering and leaving per hour" actions={<Legend />} />
        <CardBody>{loading ? <Skeleton className="h-64 sm:h-72" /> : <Chart data={hourData} interval={2} />}</CardBody>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Last 30 days" icon="chart" description="Daily entries and exits" actions={<Legend />} />
        <CardBody>
          {loading ? <Skeleton className="h-64 sm:h-72" /> : days.length === 0
            ? <EmptyState compact icon="chart" title="No history yet" description="Daily totals appear after the first full day." />
            : <Chart data={dayData} />}
        </CardBody>
        {days.length > 0 && (
          <TableWrap maxHeight="max-h-96" minWidth={480}>
            <table className="data-table">
              <thead><tr><th>Day</th><th className="r">In</th><th className="r">Out</th><th className="r">Visits</th><th className="r">Avg time inside</th></tr></thead>
              <tbody>
                {[...days].reverse().map((d) => (
                  <tr key={d.day} className="num">
                    <td className="font-medium">{new Date(`${d.day}T12:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</td>
                    <td className="r">{d.ins}</td><td className="r">{d.outs}</td>
                    <td className="r">{d.visits ?? 0}</td><td className="r">{dur(d.avg_duration_s)}</td>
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
