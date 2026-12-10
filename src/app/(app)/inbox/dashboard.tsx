import { getFormatter, getTranslations } from "next-intl/server";
import { Chip, FocusItem, Legend, MiniBars, Panel, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addDays, trendPct } from "@/lib/domain/today";
import { serverToday } from "@/lib/time/server";

/** Un élément à traiter depuis plus de 7 jours est signalé comme « en retard de tri ». */
const STALE_DAYS = 7;
const CONF = ["haute", "moyenne", "faible", "aucune"] as const;
/** Une seule teinte (accent), de la confiance la plus forte (foncé) à l'absence de suggestion (gris). */
const CONF_CLASS: Record<(typeof CONF)[number], string> = { haute: "bg-accent", moyenne: "bg-accent/60", faible: "bg-accent/30", aucune: "bg-muted/40" };
const SOURCES = ["email", "fichier", "texte"] as const;

type Conn = { status: string; last_error: string | null; last_error_at: string | null; last_success_at: string | null } | undefined;

/**
 * K'Inbox — tableau de bord (2026-12-08) : à traiter, arrivées sur 30 jours, rattachements, brouillons de réponse,
 * « À faire maintenant », arrivées par source et suggestions par niveau de confiance. Données réelles de l'utilisateur.
 */
export async function InboxDashboard({ conn, connInError }: { conn: Conn; connInError: boolean }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const now = new Date();
  const today = await serverToday();
  const d30 = addDays(today, -29), d60 = addDays(today, -59), d14 = addDays(today, -13);

  const data = await dbAsCurrentUser(async (tx, u) => {
    const items = await tx`SELECT source, status, (received_at AT TIME ZONE 'UTC')::date::text AS day, coalesce(suggestion->>'confidence', 'aucune') AS confidence
      FROM inbox_items WHERE owner_id = ${u.userId} AND (received_at >= ${d60}::date OR status = 'a_traiter') LIMIT 5000`;
    const oldest = await tx`SELECT id, subject, source, sender, received_at, coalesce(suggestion->>'confidence', 'aucune') AS confidence
      FROM inbox_items WHERE owner_id = ${u.userId} AND status = 'a_traiter' ORDER BY received_at ASC LIMIT 5`;
    const drafts = await tx`SELECT id, subject, status, error FROM email_drafts WHERE owner_id = ${u.userId} AND status IN ('brouillon','echec')
      ORDER BY (status = 'echec') DESC, updated_at DESC LIMIT 50`;
    return { items: items as unknown as { source: string; status: string; day: string; confidence: string }[], oldest, drafts };
  });

  const age = (iso: string) => Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000));
  const dayLabel = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });

  const pending = data.items.filter((i) => i.status === "a_traiter");
  const oldestAge = data.oldest[0] ? age(String(data.oldest[0].received_at)) : 0;
  const stale = pending.filter((i) => i.day <= addDays(today, -STALE_DAYS)).length;
  const last30 = data.items.filter((i) => i.day >= d30);
  const prev30 = data.items.filter((i) => i.day >= d60 && i.day < d30);
  const arrivalsTrend = trendPct(last30.length, prev30.length);
  const attached = last30.filter((i) => i.status === "rattache").length;
  const handled = last30.filter((i) => i.status !== "a_traiter").length;
  const failed = data.drafts.filter((d) => d.status === "echec");
  const toSend = data.drafts.filter((d) => d.status === "brouillon");

  const days = Array.from({ length: 14 }, (_, k) => addDays(d14, k));
  const perDay = (d: string) => data.items.filter((i) => i.day === d).length;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const candidates: Focus[] = [
    ...(connInError && conn ? [{ key: "conn", kind: "risk" as const, title: t("inboxDash.connError"), href: "/inbox/connection", cta: t("inboxDash.cta.reconnect"),
      sub: conn.last_error ? String(conn.last_error) : t("inboxDash.connErrorSub") }] : []),
    ...failed.map((d) => ({ key: `d-${d.id}`, kind: "po" as const, title: String(d.subject), href: "/inbox?view=brouillons", cta: t("inboxDash.cta.retry"),
      sub: d.error ? String(d.error) : t("inboxDash.draftFailed") })),
    ...data.oldest.map((i) => ({ key: `i-${i.id}`, kind: "action" as const, title: String(i.subject || t("inbox.item.noSubject")), href: `/inbox/${i.id}`,
      cta: i.confidence === "haute" ? t("inboxDash.cta.validate") : t("inboxDash.cta.process"),
      sub: [t(`enums.inboxSource.${i.source}`), i.sender ? String(i.sender) : null, t(`enums.confidence.${i.confidence}`), t("inboxDash.since", { days: age(String(i.received_at)) })].filter(Boolean).join(" · ") })),
  ];
  const focus = candidates.slice(0, 5);
  const more = candidates.length - focus.length + Math.max(0, pending.length - data.oldest.length);

  const bySource = SOURCES.map((s) => ({ key: s, n: last30.filter((i) => i.source === s).length }));
  const sourceMax = Math.max(...bySource.map((s) => s.n), 0);
  const byConf = CONF.map((c) => ({ key: c, n: pending.filter((i) => (CONF as readonly string[]).includes(i.confidence) ? i.confidence === c : c === "aucune").length }));

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("inboxDash.pending")} value={String(pending.length)} href="/inbox?view=a_traiter"
          sub={pending.length > 0 ? t("inboxDash.oldest", { days: oldestAge }) : t("inboxDash.pendingNone")}
          trend={stale > 0 ? { text: t("inboxDash.stale", { n: stale, days: STALE_DAYS }), tone: "warn" } : null} />
        <StatTile label={t("inboxDash.arrivals")} value={String(last30.length)} sub={t("inboxDash.arrivalsSub")}
          trend={arrivalsTrend === null ? null : { text: t("inboxDash.vsPrev", { pct: arrivalsTrend > 0 ? `+${arrivalsTrend}` : String(arrivalsTrend) }), tone: "neutral" }}>
          <MiniBars label={t("inboxDash.arrivalsChart")} points={days.map((d) => ({ key: d, label: dayLabel(d), value: perDay(d), title: `${dayLabel(d)} : ${perDay(d)}` }))} />
        </StatTile>
        <StatTile label={t("inboxDash.attached")} value={String(attached)} href="/inbox?view=rattache"
          sub={handled > 0 ? t("inboxDash.attachedRate", { pct: Math.round((attached / handled) * 100) }) : t("inboxDash.attachedNone")} />
        <StatTile label={t("inboxDash.drafts")} value={String(toSend.length + failed.length)} href="/inbox?view=brouillons"
          sub={t("inboxDash.draftsSub", { n: toSend.length })}
          trend={failed.length > 0 ? { text: t("inboxDash.draftsFailed", { n: failed.length }), tone: "danger" } : null} />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="inbox-focus" title={t("inboxDash.focus")} className="lg:col-span-3" link={{ href: "/inbox?view=a_traiter", label: t("common.seeAll") }}>
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("inboxDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
          {more > 0 && <div className="mt-3 flex flex-wrap gap-2"><Chip href="/inbox?view=a_traiter" label={t("inboxDash.more")} count={more} tone="neutral" /></div>}
        </Panel>

        <div className="grid gap-4 lg:col-span-2">
          <Panel id="inbox-sources" title={t("inboxDash.bySource")}>
            {last30.length === 0 ? <p className="text-sm text-muted">{t("inboxDash.noArrivals")}</p> : (
              <ul className="space-y-2" aria-label={t("inboxDash.bySourceChart")}>
                {bySource.map((s) => (
                  <li key={s.key} className="text-sm" title={`${t(`enums.inboxSource.${s.key}`)} : ${s.n}`}>
                    <div className="flex justify-between gap-2"><span className="text-fg">{t(`enums.inboxSource.${s.key}`)}</span><span className="tabular-nums text-fg">{s.n}</span></div>
                    <span className="mt-1 block h-2.5 rounded-r bg-surface-2">
                      {s.n > 0 && <span className="block h-2.5 rounded-r bg-accent" style={{ width: `${sourceMax > 0 ? Math.max(3, (s.n / sourceMax) * 100) : 0}%` }} />}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel id="inbox-confiance" title={t("inboxDash.byConfidence")}>
            {pending.length === 0 ? <p className="text-sm text-muted">{t("inboxDash.pendingNone")}</p> : <>
              <Segments label={t("inboxDash.byConfidenceChart")} parts={byConf.map((c) => ({ key: c.key, value: c.n, className: CONF_CLASS[c.key], title: `${t(`enums.confidence.${c.key}`)} : ${c.n}` }))} />
              <Legend items={byConf.map((c) => ({ label: `${t(`enums.confidence.${c.key}`)} (${c.n})`, className: CONF_CLASS[c.key] }))} />
              <p className="mt-2 text-xs text-muted">{t("inboxDash.byConfidenceSub")}</p>
            </>}
          </Panel>
        </div>
      </div>
    </>
  );
}
