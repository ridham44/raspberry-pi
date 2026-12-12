"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Icon, { type IconName } from "@/components/ui/Icon";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { buttonClass } from "@/components/ui/Button";
import { usePrefs } from "@/lib/prefs";
import { useMe } from "@/lib/me";
import { ago } from "@/lib/format";
import { call, type Company } from "@/lib/admin";

/** Admin portal home: every customer company at a glance (no camera data, only health and counts). */
export default function AdminOverview() {
  const { t } = usePrefs();
  const me = useMe();
  const [list, setList] = useState<Company[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (me?.role !== "superadmin") return;
    const load = () => call("/api/admin/companies").then((j) => { setList(j.companies); setErr(null); setNow(Date.now()); })
      .catch((e: Error) => setErr(e.message));
    load();
    const i = setInterval(load, 60_000);                 // health refreshes every minute
    return () => clearInterval(i);
  }, [me?.role]);

  const all = list ?? [];
  const active = all.filter((c) => c.status === "active");
  const sum = (k: keyof Company) => all.reduce((n, c) => n + (c[k] as number), 0);
  const attention = active.filter((c) => c.cameras > 0 && c.cameras_live === 0);

  const tiles: { label: string; value: React.ReactNode; sub?: string; icon: IconName }[] = [
    { label: t("oCompanies"), value: all.length, sub: `${active.length} ${t("cActive").toLowerCase()} · ${all.length - active.length} ${t("cSuspended").toLowerCase()}`, icon: "layers" },
    { label: t("oLogins"), value: sum("users"), icon: "users" },
    { label: t("oCamsLive"), value: <>{sum("cameras_live")}<span className="text-base font-normal text-muted"> / {sum("cameras")}</span></>, icon: "camera" },
    { label: t("oPcsOnline"), value: <>{sum("pcs_online")}<span className="text-base font-normal text-muted"> / {sum("pcs")}</span></>, icon: "cpu" },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t("overview")} icon="chart" eyebrow={t("oEyebrow")} description={t("oDesc")}
        actions={<Link href="/admin/companies" className={buttonClass("primary")}><Icon name="layers" size={16} />{t("companies")}</Link>} />

      {err && <div className="card"><EmptyState icon="alert" title={err} /></div>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.label} className="card p-5">
            <p className="flex items-center gap-2 text-sm text-muted"><Icon name={x.icon} size={15} />{x.label}</p>
            {list === null ? <Skeleton className="mt-3 h-8 w-20" /> : <p className="num mt-2 text-3xl font-semibold tracking-tight">{x.value}</p>}
            {x.sub && list !== null && <p className="mt-1 text-xs text-muted">{x.sub}</p>}
          </div>))}
      </div>

      <Card>
        <CardHeader title={t("oAttention")} icon="alert" count={attention.length || undefined} description={t("oAttentionSub")} />
        <div className="px-5 pb-5">
          {list === null ? <Skeleton className="h-10" />
            : attention.length === 0 ? <p className="flex items-center gap-2 text-sm text-good"><Icon name="checkCircle" size={15} />{t("oAllGood")}</p>
            : <ul className="scroll-panel max-h-64 space-y-2 overflow-y-auto">
                {attention.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 rounded-xl bg-bad/5 px-3 py-2 text-sm ring-1 ring-bad/20">
                    <span className="flex-1 font-medium">{c.name}</span>
                    <span className="text-muted">{t("cLastData")}: {c.last_seen ? ago(c.last_seen, now) : t("cNever")}</span>
                    <Link href={`/admin/companies?open=${c.id}`} className="text-accent hover:underline">{t("oOpen")}</Link>
                  </li>))}
              </ul>}
        </div>
      </Card>

      <div>
        <h2 className="mb-3 text-sm font-semibold text-muted">{t("companies")}</h2>
        {list === null ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-36" />)}</div>
          : all.length === 0 ? <div className="card"><EmptyState icon="layers" title={t("cNone")}
              action={<Link href="/admin/companies" className={buttonClass("outline")}>{t("cNew")}</Link>} /></div>
          : <div className={`grid gap-4 sm:grid-cols-2 xl:grid-cols-3 ${all.length > 9 ? "scroll-panel max-h-[70vh] overflow-y-auto pr-1" : ""}`}>
              {all.map((c) => {
                const live = c.cameras_live > 0;
                return (
                  <div key={c.id} className="card flex flex-col p-5">
                    <div className="flex items-start gap-3">
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-[15px] font-semibold uppercase text-accent">{c.name.slice(0, 1)}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{c.name}</p>
                        <p className="text-xs text-muted">{c.slug}</p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${c.status !== "active" ? "bg-bad/10 text-bad ring-bad/25"
                        : live ? "bg-good/10 text-good ring-good/25" : "bg-subtle text-muted ring-line"}`}>
                        {c.status !== "active" ? t("cSuspended") : live ? t("cLive") : t("cActive")}</span>
                    </div>
                    <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                      {([[t("cUsers"), c.users], [t("cCameras"), `${c.cameras_live}/${c.cameras}`], [t("cPcs"), `${c.pcs_online}/${c.pcs}`]] as const).map(([k, v]) => (
                        <div key={k} className="rounded-lg bg-subtle py-2"><dt className="text-[11px] text-muted">{k}</dt><dd className="num text-sm font-semibold">{v}</dd></div>))}
                    </dl>
                    <div className="mt-4 flex items-center justify-between text-xs text-muted">
                      <span>{t("cLastData")}: {c.last_seen ? ago(c.last_seen, now) : t("cNever")}</span>
                      <Link href={`/admin/companies?open=${c.id}`} className={buttonClass("ghost", "sm")}>{t("oOpen")}</Link>
                    </div>
                  </div>);
              })}
            </div>}
      </div>
    </div>
  );
}
