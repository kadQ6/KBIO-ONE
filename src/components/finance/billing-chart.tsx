import { getFormatter, getTranslations } from "next-intl/server";

/** Facturé (TTC) et encaissé par mois, une devise : barres groupées, sans addition entre devises. */
export async function BillingChart({ months, currency }: { months: { month: string; invoiced: number; collected: number }[]; currency: string }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const max = Math.max(1, ...months.flatMap((m) => [m.invoiced, m.collected]));
  const W = 600, H = 180, pad = 24, slot = (W - pad) / months.length, bw = Math.min(26, slot / 3);
  const y = (v: number) => H - 22 - (v / max) * (H - 40);
  const monthLabel = (m: string) => fmt.dateTime(new Date(`${m}-01T00:00:00Z`), { month: "short", timeZone: "UTC" });
  const money = (v: number) => fmt.number(v, { style: "currency", currency, maximumFractionDigits: 0 });
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-48 w-full" role="img"
        aria-label={t("finance.chart.aria", { currency, detail: months.map((m) => `${monthLabel(m.month)} ${money(m.invoiced)} / ${money(m.collected)}`).join(" ; ") })}>
        <line x1={pad} x2={W} y1={H - 22} y2={H - 22} className="stroke-border" />
        {months.map((m, i) => {
          const x = pad + i * slot + slot / 2;
          return (
            <g key={m.month}>
              <rect x={x - bw - 1} y={y(m.invoiced)} width={bw} height={H - 22 - y(m.invoiced)} rx={2} className="fill-muted/50"><title>{`${t("finance.chart.invoiced")} ${money(m.invoiced)}`}</title></rect>
              <rect x={x + 1} y={y(m.collected)} width={bw} height={H - 22 - y(m.collected)} rx={2} className="fill-accent"><title>{`${t("finance.chart.collected")} ${money(m.collected)}`}</title></rect>
              <text x={x} y={H - 6} textAnchor="middle" className="fill-muted text-[11px]">{monthLabel(m.month)}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="flex flex-wrap gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-muted/50" />{t("finance.chart.invoiced")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-accent" />{t("finance.chart.collected")}</span>
        <span>{t("finance.chart.max", { amount: money(max) })}</span>
      </figcaption>
    </figure>
  );
}
