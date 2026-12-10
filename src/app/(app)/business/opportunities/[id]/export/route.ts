import { getTranslations } from "next-intl/server";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { lineCosting, proposalTotals } from "@/lib/domain/costing";
import { compare, loadComparisonData } from "@/lib/queries/business";
import { writeWorkbook } from "@/lib/spreadsheet";
import { serverToday } from "@/lib/time/server";

const UUID = /^[0-9a-f-]{36}$/i;
type Cell = string | number | null;
const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Export Excel (comparatif ou version d'offre), lu sous RLS. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  if (!can(user.role, "business.view")) return new Response("Not found", { status: 404 });
  const { id } = await params;
  const url = new URL(req.url);
  const type = url.searchParams.get("type");
  if (!UUID.test(id) || (type !== "comparison" && type !== "offer")) return new Response("Bad request", { status: 400 });
  const t = await getTranslations();

  const result = await dbAsCurrentUser(async (tx) => {
    const [opp] = await tx`SELECT id, title, currency FROM opportunities WHERE id = ${id}`;
    if (!opp) return null;
    if (type === "comparison") {
      const ccy = /^[A-Z]{3}$/.test(url.searchParams.get("ccy") ?? "") ? url.searchParams.get("ccy")! : String(opp.currency);
      const data = await loadComparisonData(tx, id);
      const { rows, summaries } = compare(data, ccy, await serverToday());
      const header = [t("fields.lot"), t("fields.line_no"), t("fields.reference"), t("fields.designation"), t("fields.quantity"), t("fields.unit"),
        ...summaries.flatMap((s) => [`${s.quote.supplier_name} (${s.quote.currency})`, `${s.quote.supplier_name} (${ccy})`]), t("business.compare.best")];
      const body = rows.map((r): Cell[] => [
        r.requirement.lot, r.requirement.line_no, r.requirement.reference ?? null, r.requirement.designation, n(r.requirement.quantity), r.requirement.unit,
        ...summaries.flatMap((s): Cell[] => {
          const valid = (r.cells[s.quote.id] ?? []).filter((c) => c.validated && !c.line.is_option);
          if (valid.length === 0) return [t("business.compare.missing"), null];
          const net = valid.reduce((a, c) => a + c.net.toNumber(), 0);
          const conv = valid.every((c) => c.converted) ? valid.reduce((a, c) => a + c.converted!.toNumber(), 0) : null;
          return [net, conv];
        }),
        r.bestQuoteId ? summaries.find((s) => s.quote.id === r.bestQuoteId)?.quote.supplier_name ?? null : null,
      ]);
      const sumRows = summaries.map((s): Cell[] => [s.quote.supplier_name, s.quote.currency, s.totalNet.toNumber(), s.totalConverted?.toNumber() ?? null,
        s.rate ? `${s.rate.rate.toString()} (${s.rate.date}, ${s.rate.source})` : t("business.compare.missingRate", { from: s.quote.currency, to: ccy }),
        `${s.coveredCount}/${rows.length}`, s.missing.map((m) => `${m.lot}.${m.line_no}`).join(", "), s.extras.length]);
      return {
        name: "comparatif",
        sheets: [
          { name: t("business.tabs.comparatif"), header, rows: body, widths: [6, 6, 14, 48, 8, 6] },
          { name: t("business.compare.totalNet"), header: [t("fields.supplier_org_id"), t("fields.currency"), t("business.compare.totalNet"), `${t("business.compare.totalConverted")} (${ccy})`,
            t("fields.fx_rate"), t("business.compare.covered"), t("business.compare.missingLines"), t("business.compare.extras")], rows: sumRows, widths: [30, 8, 16, 18, 30, 10, 30, 10] },
        ],
      };
    }
    const vid = url.searchParams.get("v") ?? "";
    if (!UUID.test(vid)) return null;
    const [v] = await tx`SELECT v.* FROM proposal_versions v JOIN proposals p ON p.id = v.proposal_id WHERE v.id = ${vid} AND p.opportunity_id = ${id}`;
    if (!v) return null;
    const lines = await tx`SELECT * FROM proposal_lines WHERE version_id = ${vid} ORDER BY line_no`;
    const tot = proposalTotals(v as never, lines as never);
    const rowsOut = lines.map((l): Cell[] => {
      const c = lineCosting(l as never);
      return [n(l.line_no), String(l.designation), n(l.quantity), l.unit as string | null, n(l.unit_purchase), String(l.purchase_currency), n(l.fx_rate),
        n(l.freight_pct), n(l.customs_pct), c.landedUnit.toDecimalPlaces(4).toNumber(), n(l.margin_pct), c.priceUnit.toDecimalPlaces(4).toNumber(), c.price.toDecimalPlaces(2).toNumber()];
    });
    rowsOut.push([], [null, t("business.offer.fixed"), null, null, null, null, null, null, null, null, null, null, tot.fixed.toNumber()],
      [null, t("business.offer.risk"), null, null, null, null, null, null, null, null, null, null, tot.risk.toDecimalPlaces(2).toNumber()],
      [null, t("business.offer.totalCost"), null, null, null, null, null, null, null, null, null, null, tot.totalCost.toNumber()],
      [null, t("business.offer.totalPrice"), null, null, null, null, null, null, null, null, null, null, tot.totalPrice.toNumber()]);
    return {
      name: `offre-v${v.version_no}${v.status === "validee" ? "" : "-brouillon"}`,
      sheets: [{ name: `V${v.version_no} ${v.currency}`, header: ["#", t("fields.designation"), t("fields.quantity"), t("fields.unit"), t("fields.unit_purchase"),
        t("fields.purchase_currency"), t("fields.fx_rate"), t("fields.freight_pct"), t("fields.customs_pct"), t("business.offer.landed"), t("fields.margin_pct"),
        t("business.offer.price"), t("fields.total")], rows: rowsOut, widths: [5, 48, 8, 6, 12, 8, 10, 8, 8, 12, 8, 12, 14] }],
    };
  });
  if (!result) return new Response("Not found", { status: 404 });
  const buf = await writeWorkbook(result.sheets);
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${result.name}.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
}
