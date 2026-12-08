import { getFormatter, getTranslations } from "next-intl/server";
import { MiniBars, Panel, Ring, StatTile } from "@/components/today/dashboard";
import { Badge } from "@/components/ui/feedback";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addDays, trendPct } from "@/lib/domain/today";

const PURPOSES = ["assistant", "briefing", "report_summary", "extraction"] as const;
type Run = { purpose: string; status: string; day: string; created_at: string; tokens: number; tool_calls: number };

/** Tuiles de l'Assistant (2026-12-08) : état de l'IA, budget mensuel de l'espace, demandes de l'utilisateur et taux de réussite (30 j). */
export async function loadAssistantRuns() {
  const today = new Date().toISOString().slice(0, 10);
  return dbAsCurrentUser(async (tx, u) => {
    const rows = await tx`SELECT purpose, status, (created_at AT TIME ZONE 'UTC')::date::text AS day, created_at,
        (input_tokens + output_tokens)::int AS tokens, tool_calls FROM ai_runs
      WHERE user_id = ${u.userId} AND created_at >= ${addDays(today, -59)}::date ORDER BY created_at DESC LIMIT 2000`;
    return rows as unknown as Run[];
  });
}

export async function AssistantTiles({ runs, ok, reason, used, limit }: { runs: Run[]; ok: boolean; reason?: string; used: number; limit: number }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const today = new Date().toISOString().slice(0, 10);
  const d30 = addDays(today, -29), d14 = addDays(today, -13);
  const last30 = runs.filter((r) => r.day >= d30);
  const prev30 = runs.filter((r) => r.day < d30);
  const trend = trendPct(last30.length, prev30.length);
  const failed = last30.filter((r) => r.status !== "ok").length;
  const days = Array.from({ length: 14 }, (_, k) => addDays(d14, k));
  const perDay = (d: string) => runs.filter((r) => r.day === d).length;
  const dayLabel = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });
  const compact = (n: number) => fmt.number(n, { notation: "compact", maximumFractionDigits: 1 });
  const pct = limit > 0 ? Math.round((used / limit) * 100) : 0;

  return (
    <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatTile label={t("assistantDash.state")} value={ok ? t("assistantDash.on") : t("assistantDash.off")}
        sub={ok ? t("assistantDash.onSub") : t(`assistantDash.reason.${reason ?? "disabled"}`)}
        trend={ok ? null : { text: t("assistantDash.offTag"), tone: "neutral" }} />
      <StatTile label={t("assistantDash.budget")} value={compact(used)} sub={t("assistantDash.budgetSub", { limit: compact(limit), pct })}
        trend={pct >= 80 ? { text: t("assistantDash.budgetHigh"), tone: pct >= 100 ? "danger" : "warn" } : null}>
        <Ring value={used} max={limit} label={t("assistantDash.budgetRing", { pct })} />
      </StatTile>
      <StatTile label={t("assistantDash.requests")} value={String(last30.length)} sub={t("assistantDash.requestsSub")}
        trend={trend === null ? null : { text: t("assistantDash.vsPrev", { pct: trend > 0 ? `+${trend}` : String(trend) }), tone: "neutral" }}>
        <MiniBars label={t("assistantDash.requestsChart")} points={days.map((d) => ({ key: d, label: dayLabel(d), value: perDay(d), title: `${dayLabel(d)} : ${perDay(d)}` }))} />
      </StatTile>
      <StatTile label={t("assistantDash.success")} value={last30.length ? `${Math.round(((last30.length - failed) / last30.length) * 100)} %` : "—"}
        sub={last30.length ? t("assistantDash.successSub", { n: last30.length }) : t("assistantDash.noRequests")}
        trend={failed > 0 ? { text: t("assistantDash.failed", { n: failed }), tone: "warn" } : null} />
    </div>
  );
}

export async function AssistantPanels({ runs }: { runs: Run[] }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d30 = addDays(new Date().toISOString().slice(0, 10), -29);
  const last30 = runs.filter((r) => r.day >= d30);
  const byPurpose = PURPOSES.map((p) => ({ key: p, n: last30.filter((r) => r.purpose === p).length }));
  const max = Math.max(...byPurpose.map((p) => p.n), 0);
  const recent = runs.slice(0, 6);

  return (
    <div className="mt-6 grid gap-4 lg:grid-cols-5">
      <Panel id="assistant-recent" title={t("assistantDash.recent")} className="lg:col-span-3">
        {recent.length === 0 ? <p className="text-sm text-muted">{t("assistantDash.noRequests")}</p> : (
          <ul className="divide-y divide-border text-sm">
            {recent.map((r, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 font-medium text-fg">{t(`ai.purpose.${r.purpose}`)}</span>
                <Badge tone={r.status === "ok" ? "ok" : r.status === "erreur" ? "danger" : "warn"}>{t(`ai.runStatus.${r.status}`)}</Badge>
                <span className="text-xs text-muted">{fmt.dateTime(new Date(String(r.created_at)), { dateStyle: "medium", timeStyle: "short" })} · {t("assistantDash.tokens", { n: fmt.number(r.tokens) })}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">{t("assistantDash.recentSub")}</p>
      </Panel>
      <Panel id="assistant-usages" title={t("assistantDash.byPurpose")} className="lg:col-span-2">
        {last30.length === 0 ? <p className="text-sm text-muted">{t("assistantDash.noRequests")}</p> : (
          <ul className="space-y-2" aria-label={t("assistantDash.byPurposeChart")}>
            {byPurpose.map((p) => (
              <li key={p.key} className="text-sm" title={`${t(`ai.purpose.${p.key}`)} : ${p.n}`}>
                <div className="flex justify-between gap-2"><span className="text-fg">{t(`ai.purpose.${p.key}`)}</span><span className="tabular-nums text-fg">{p.n}</span></div>
                <span className="mt-1 block h-2.5 rounded-r bg-surface-2">
                  {p.n > 0 && <span className="block h-2.5 rounded-r bg-accent" style={{ width: `${max > 0 ? Math.max(3, (p.n / max) * 100) : 0}%` }} />}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
