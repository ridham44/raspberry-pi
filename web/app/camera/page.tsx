"use client";
import { useEffect, useState } from "react";
import { supabase, DEVICE, type Device } from "@/lib/supabase";
import LiveVideo from "@/components/LiveVideo";
import StatusPill, { MetaChip } from "@/components/StatusPill";
import PageHeader from "@/components/ui/PageHeader";
import Icon from "@/components/ui/Icon";

// Plain camera footage: straight from the camera, no analysis, no boxes or labels.
export default function CameraPage() {
  const [dev, setDev] = useState<Device | null>(null);
  const [cabinAt, setCabinAt] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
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
    return () => { clearInterval(r); clearInterval(t); };
  }, []);
  const lastMs = Math.max(dev?.last_seen ? new Date(dev.last_seen).getTime() : 0, cabinAt ? new Date(cabinAt).getTime() : 0);
  const online = lastMs > 0 && now - lastMs < 45e3;
  return (
    <div className="space-y-6">
      <PageHeader title="Camera" description="Raw footage straight from the camera, with no analysis overlay."
        meta={<>
          <StatusPill online={online} lastMs={lastMs} now={now} />
          {dev?.source && <MetaChip><Icon name="camera" size={13} />Source: {dev.source}</MetaChip>}
          {online && dev?.error && <MetaChip tone="warn"><Icon name="alert" size={13} />{dev.error}</MetaChip>}
        </>} />
      <LiveVideo url={dev?.video_url} online={online} title="Raw footage" path="/raw" maxWidth="max-w-6xl"
        note="Straight from the camera: no analysis, no boxes" />
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { icon: "eye" as const, t: "Unprocessed view", d: "Exactly what the lens sees. Useful for checking angle, focus and lighting." },
          { icon: "maximize" as const, t: "Full screen", d: "Use Full screen on the player for a large display or a demo screen." },
          { icon: "refresh" as const, t: "Auto-reconnect", d: "If the stream drops, it retries by itself every few seconds." },
        ].map((x) => (
          <div key={x.t} className="flex gap-3 rounded-[14px] border border-line bg-panel/60 p-4">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-subtle text-muted"><Icon name={x.icon} size={16} /></span>
            <div><p className="text-sm font-medium">{x.t}</p><p className="mt-0.5 text-[13px] text-muted">{x.d}</p></div>
          </div>
        ))}
      </div>
    </div>
  );
}
