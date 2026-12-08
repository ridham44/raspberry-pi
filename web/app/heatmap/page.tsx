"use client";
import { useEffect, useState } from "react";
import { supabase, DEVICE, type Device } from "@/lib/supabase";
import StatusPill from "@/components/StatusPill";
import PageHeader from "@/components/ui/PageHeader";
import { Card, CardHeader, CardBody } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/Feedback";

// Occupancy heatmap: where people stand/sit through the day, drawn on the Pi and served as a JPEG.
export default function HeatmapPage() {
  const [dev, setDev] = useState<Device | null>(null);
  const [cabinAt, setCabinAt] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const load = async () => {
      const [d, c] = await Promise.all([
        supabase.from("devices").select("id,name,last_seen,online,fps,cpu_temp,source,error,video_url").eq("id", DEVICE).maybeSingle(),
        supabase.from("live_cabin").select("updated_at").eq("device_id", DEVICE).maybeSingle(),
      ]);
      if (d.data) setDev(d.data as Device);
      setCabinAt((c.data as { updated_at: string } | null)?.updated_at ?? null);
    };
    load();
    const r = setInterval(load, 20e3), t = setInterval(() => setNow(Date.now()), 1000);
    const img = setInterval(() => setTick((k) => k + 1), 15e3);   // refresh the heatmap image every 15 s
    return () => { clearInterval(r); clearInterval(t); clearInterval(img); };
  }, []);

  const lastMs = Math.max(dev?.last_seen ? new Date(dev.last_seen).getTime() : 0, cabinAt ? new Date(cabinAt).getTime() : 0);
  const online = lastMs > 0 && now - lastMs < 45e3;
  const src = dev?.video_url ? `${dev.video_url}/heatmap.jpg?t=${tick}` : null;

  return (
    <div className="space-y-6">
      <PageHeader title="Occupancy heatmap" icon="flame" eyebrow="Today" description="Where people spend time through the day — busiest seats and areas."
        meta={<StatusPill online={online} lastMs={lastMs} now={now} label={dev?.name ?? DEVICE} />} />

      <Card className="overflow-hidden">
        <CardHeader title="Today's heatmap" icon="flame"
          description="Warmer colours = more time spent there. Resets at midnight."
          actions={<Button variant="outline" size="sm" icon="refresh" onClick={() => setTick((k) => k + 1)}>Refresh</Button>} />
        <CardBody>
          {!src ? (
            <EmptyState icon="flame" title={online ? "Heatmap not available yet" : "Camera offline"}
              description={online ? "The Pi sends the heatmap link when its tunnel starts." : "The heatmap returns when the Pi is back online."} />
          ) : (
            <div className="relative mx-auto w-full max-w-4xl overflow-hidden rounded-xl bg-black ring-1 ring-line" style={{ aspectRatio: "4 / 3" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img key={tick} src={src} alt="Occupancy heatmap" className="absolute inset-0 h-full w-full object-contain" />
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted">
            <span className="flex items-center gap-2">
              <span className="h-2.5 w-16 rounded-full" style={{ background: "linear-gradient(90deg,#30123b,#28bbec,#a2fc3c,#fb8022,#7a0403)" }} />
              less ← time spent → more
            </span>
            <span className="flex items-center gap-1.5"><Icon name="info" size={13} />Builds up through the day from where people sit and stand.</span>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
