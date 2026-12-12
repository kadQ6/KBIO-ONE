import { getFormatter, getTranslations } from "next-intl/server";
import { Chip, FocusItem, MiniBars, Panel, Ring, StatTile, type FocusKind } from "@/components/today/dashboard";
import { aiStatus } from "@/lib/ai/client";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, requireUser } from "@/lib/auth/session";
import { addDays, trendPct } from "@/lib/domain/today";
import { cn } from "@/lib/utils";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";
import { appVersion } from "@/lib/version";

export const generateMetadata = titled("settings");
export const dynamic = "force-dynamic";

/** Un membre actif sans connexion depuis ce délai (jours) est signalé. */
const IDLE_DAYS = 90;
/** Invitations expirant dans ce délai (jours) : à relancer. */
const INVITE_SOON_DAYS = 3;

/**
 * Paramètres — tableau de bord (2026-12-08) : membres (droits membres), entités juridiques (droits entités), activité du journal
 * d'audit (droits audit) et état de l'IA (administrateur) ; « À faire maintenant » et répartitions. Aucune donnée de salaire ni secret.
 */
export default async function SettingsDashboard() {
  const user = await requireUser();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const caps = { members: can(user.role, "members.manage"), entities: can(user.role, "entities.manage"), audit: can(user.role, "audit.view"), ai: can(user.role, "settings.manage") };
  const today = await serverToday();
  const d14 = addDays(today, -13), d7 = addDays(today, -6);

  // Audit 2026-12 : version en service (commit déployé, dernière migration appliquée) et anomalies de reprise ouvertes
  const version = caps.ai ? await appVersion() : null;
  const data = await dbAsCurrentUser(async (tx) => {
    const members = caps.members ? await tx`SELECT m.id, m.role, u.full_name, u.last_login_at, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.is_active AND u.is_active ORDER BY u.full_name` : [];
    const invitations = caps.members ? await tx`SELECT id, email, role, expires_at FROM invitations
      WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY expires_at` : [];
    const entities = caps.entities ? await tx`SELECT id, code, name, currency,
        (coalesce(btrim(registration_number), '') = '' OR coalesce(btrim(tax_id), '') = '' OR coalesce(btrim(address), '') = '') AS incomplete
      FROM legal_entities WHERE archived_at IS NULL ORDER BY code` : [];
    const audit = caps.audit ? await tx`SELECT (occurred_at AT TIME ZONE 'UTC')::date::text AS day, table_name, count(*)::int AS n FROM audit_events
      WHERE occurred_at >= ${d14}::date GROUP BY 1, 2` : [];
    const ai = caps.ai ? await aiStatus(tx) : null;
    const [mi] = caps.ai ? await tx`SELECT count(*)::int AS n FROM migration_issues WHERE resolved_at IS NULL` : [{ n: 0 }];
    return { members, invitations, entities, audit, ai, migrationIssues: Number(mi?.n ?? 0) };
  });

  const now = new Date();
  const ageDays = (v: unknown) => Math.floor((now.getTime() - new Date(String(v)).getTime()) / 86_400_000);
  const dLabel = (v: unknown) => fmt.dateTime(new Date(String(v)), { dateStyle: "medium" });
  const idle = data.members.filter((m) => (m.last_login_at ? ageDays(m.last_login_at) : ageDays(m.created_at)) > IDLE_DAYS);
  const inviteSoon = data.invitations.filter((i) => new Date(String(i.expires_at)).getTime() - now.getTime() < INVITE_SOON_DAYS * 86_400_000);
  const incomplete = data.entities.filter((e) => e.incomplete);
  const currencies = [...new Set(data.entities.map((e) => String(e.currency)))];
  const auditDay = (d: string) => data.audit.filter((a) => a.day === d).reduce((s, a) => s + Number(a.n), 0);
  const days = Array.from({ length: 14 }, (_, k) => addDays(d14, k));
  const last7 = days.filter((d) => d >= d7).reduce((s, d) => s + auditDay(d), 0);
  const prev7 = days.filter((d) => d < d7).reduce((s, d) => s + auditDay(d), 0);
  const auditTrend = trendPct(last7, prev7);
  const byTable = Object.entries(data.audit.filter((a) => a.day >= d7).reduce<Record<string, number>>((acc, a) => ({ ...acc, [String(a.table_name)]: (acc[String(a.table_name)] ?? 0) + Number(a.n) }), {}))
    .sort((a, b) => b[1] - a[1]).slice(0, 6);
  const tableMax = Math.max(...byTable.map(([, n]) => n), 0);
  const byRole = Object.entries(data.members.reduce<Record<string, number>>((acc, m) => ({ ...acc, [String(m.role)]: (acc[String(m.role)] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
  const roleMax = Math.max(...byRole.map(([, n]) => n), 0);
  const ai = data.ai;
  const aiPct = ai && ai.settings.monthly_token_limit > 0 ? Math.round((ai.used / ai.settings.monthly_token_limit) * 100) : 0;
  const dayLabel = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const candidates: Focus[] = [
    ...(ai && !ai.ok && ai.reason !== "no_key" ? [{ key: "ai", kind: "authorization" as const, title: t("settingsDash.aiOff"), href: "/settings/ai", cta: t("settingsDash.cta.configure"),
      sub: t(`assistantDash.reason.${ai.reason}`) }] : []),
    ...inviteSoon.map((i) => ({ key: `i-${i.id}`, kind: "milestone" as const, title: String(i.email), href: "/settings/members", cta: t("settingsDash.cta.resend"),
      sub: `${t(`roles.${i.role}`)} · ${t("settingsDash.inviteExpires", { date: dLabel(i.expires_at) })}` })),
    ...incomplete.map((e) => ({ key: `e-${e.id}`, kind: "action" as const, title: `${e.code} · ${e.name}`, href: "/settings/entities", cta: t("settingsDash.cta.complete"),
      sub: t("settingsDash.entityIncomplete") })),
    ...idle.map((m) => ({ key: `m-${m.id}`, kind: "action" as const, title: String(m.full_name), href: "/settings/members", cta: t("settingsDash.cta.review"),
      sub: `${t(`roles.${m.role}`)} · ${m.last_login_at ? t("settingsDash.lastLogin", { date: dLabel(m.last_login_at) }) : t("settingsDash.neverLogged")}` })),
  ];
  const focus = candidates.slice(0, 5);
  const tiles = [caps.members, caps.entities, caps.audit, caps.ai].filter(Boolean).length;

  return (
    <>
      <div className={cn("mb-4 grid gap-3 sm:grid-cols-2", tiles >= 4 ? "xl:grid-cols-4" : tiles === 3 ? "xl:grid-cols-3" : "")}>
        {caps.members && (
          <StatTile label={t("settingsDash.members")} value={String(data.members.length)} href="/settings/members"
            sub={t("settingsDash.invitations", { n: data.invitations.length })}
            trend={idle.length > 0 ? { text: t("settingsDash.idle", { n: idle.length, days: IDLE_DAYS }), tone: "warn" } : null} />
        )}
        {caps.entities && (
          <StatTile label={t("settings.entities")} value={String(data.entities.length)} href="/settings/entities"
            sub={currencies.length ? t("settingsDash.currencies", { list: currencies.join(", ") }) : t("settingsDash.noEntity")}
            trend={incomplete.length > 0 ? { text: t("settingsDash.incomplete", { n: incomplete.length }), tone: "warn" } : null} />
        )}
        {caps.audit && (
          <StatTile label={t("settingsDash.activity")} value={fmt.number(last7)} href="/settings/audit" sub={t("settingsDash.activitySub")}
            trend={auditTrend === null ? null : { text: t("settingsDash.vsPrev", { pct: auditTrend > 0 ? `+${auditTrend}` : String(auditTrend) }), tone: "neutral" }}>
            <MiniBars label={t("settingsDash.activityChart")} points={days.map((d) => ({ key: d, label: dayLabel(d), value: auditDay(d), title: `${dayLabel(d)} : ${auditDay(d)}` }))} />
          </StatTile>
        )}
        {ai && (
          <StatTile label={t("assistantDash.state")} value={ai.ok ? t("assistantDash.on") : t("assistantDash.off")} href="/settings/ai"
            sub={ai.ok ? t("settingsDash.aiTokens", { pct: aiPct }) : t(`assistantDash.reason.${ai.reason}`)}
            trend={aiPct >= 80 ? { text: t("assistantDash.budgetHigh"), tone: aiPct >= 100 ? "danger" : "warn" } : null}>
            <Ring value={ai.used} max={ai.settings.monthly_token_limit} label={t("assistantDash.budgetRing", { pct: aiPct })} />
          </StatTile>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="parametres-focus" title={t("settingsDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("settingsDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
          {candidates.length > focus.length && (
            <div className="mt-3 flex flex-wrap gap-2">
              {idle.length > 0 && <Chip href="/settings/members" label={t("settingsDash.chipIdle")} count={idle.length} tone="warn" />}
              {incomplete.length > 0 && <Chip href="/settings/entities" label={t("settingsDash.chipIncomplete")} count={incomplete.length} tone="neutral" />}
            </div>
          )}
        </Panel>

        <div className="grid gap-4 lg:col-span-2">
          {caps.members && (
            <Panel id="parametres-roles" title={t("settingsDash.byRole")} link={{ href: "/settings/members", label: t("common.seeAll") }}>
              <ul className="space-y-2" aria-label={t("settingsDash.byRoleChart")}>
                {byRole.map(([r, n]) => (
                  <li key={r} className="text-sm" title={`${t(`roles.${r}`)} : ${n}`}>
                    <div className="flex justify-between gap-2"><span className="text-fg">{t(`roles.${r}`)}</span><span className="tabular-nums text-fg">{n}</span></div>
                    <span className="mt-1 block h-2.5 rounded-r bg-surface-2"><span className="block h-2.5 rounded-r bg-accent" style={{ width: `${roleMax > 0 ? Math.max(3, (n / roleMax) * 100) : 0}%` }} /></span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {caps.audit && (
            <Panel id="parametres-audit" title={t("settingsDash.byTable")} link={{ href: "/settings/audit", label: t("common.seeAll") }}>
              {byTable.length === 0 ? <p className="text-sm text-muted">{t("settingsDash.noActivity")}</p> : (
                <ul className="space-y-2" aria-label={t("settingsDash.byTableChart")}>
                  {byTable.map(([k, n]) => (
                    <li key={k} className="text-sm" title={`${k} : ${n}`}>
                      <div className="flex justify-between gap-2"><span className="min-w-0 truncate font-mono text-xs text-fg">{k}</span><span className="tabular-nums text-fg">{n}</span></div>
                      <span className="mt-1 block h-2.5 rounded-r bg-surface-2"><span className="block h-2.5 rounded-r bg-accent" style={{ width: `${tableMax > 0 ? Math.max(3, (n / tableMax) * 100) : 0}%` }} /></span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
          {version && (
            <Panel id="parametres-version" title={t("settingsDash.version.title")}>
              <dl className="space-y-1 text-sm" data-up-to-date={version.upToDate ? "oui" : "non"}>
                <div className="flex justify-between gap-2"><dt className="text-muted">{t("settingsDash.version.commit")}</dt>
                  <dd className="font-mono text-xs" data-commit={version.commit ?? "inconnu"}>{version.commit ? version.commit.slice(0, 12) : t("settingsDash.version.unknown")}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-muted">{t("settingsDash.version.migration")}</dt>
                  <dd className="min-w-0 truncate font-mono text-xs" title={version.appliedMigration ?? ""}>{version.appliedMigration ?? "—"}</dd></div>
              </dl>
              {!version.upToDate && <p className="mt-2 text-xs font-medium text-warn">{t("settingsDash.version.behind", { expected: version.expectedMigration ?? "—" })}</p>}
              {data.migrationIssues > 0 && <p className="mt-2 text-xs font-medium text-warn" data-migration-issues={data.migrationIssues}>{t("settingsDash.version.issues", { n: data.migrationIssues })}</p>}
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
