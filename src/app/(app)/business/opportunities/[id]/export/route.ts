import { getTranslations } from "next-intl/server";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { lineCosting, lineSale, proposalTotals } from "@/lib/domain/costing";
import { compare, loadComparisonData } from "@/lib/queries/business";
import { writeWorkbook } from "@/lib/spreadsheet";
import { serverToday } from "@/lib/time/server";
import { clientOffer } from "@/lib/domain/client-offer";
import { brandedDocx, brandedPdf, brandedXlsx, type BrandedDoc } from "@/lib/offer/documents";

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
  if (!UUID.test(id) || !["comparison", "offer", "compliance", "rfq", "client_offer"].includes(type ?? "")) return new Response("Bad request", { status: 400 });
  const t = await getTranslations();
  if (type === "compliance") return complianceExport(id, t);
  if (type === "rfq" || type === "client_offer") {
    const format = url.searchParams.get("format") ?? "pdf";
    if (!["pdf", "docx", "xlsx"].includes(format)) return new Response("Bad request", { status: 400 });
    const doc = type === "rfq" ? await rfqDoc(id, url.searchParams.get("r") ?? "", t, format === "xlsx")
      : await offerDoc(id, url.searchParams.get("v") ?? "", t, format === "xlsx");
    if (!doc) return new Response("Not found", { status: 404 });
    const buf = format === "pdf" ? await brandedPdf(doc.doc) : format === "docx" ? await brandedDocx(doc.doc) : await brandedXlsx(doc.doc, doc.numeric);
    const mime = format === "pdf" ? "application/pdf" : format === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": mime, "Content-Disposition": `${format === "pdf" ? "inline" : "attachment"}; filename="${doc.name}.${format}"`, "Cache-Control": "private, no-store" } });
  }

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
      const sale = lineSale(l as never, String(v.currency));
      return [n(l.line_no), String(l.designation), n(l.quantity), l.unit as string | null, n(l.unit_purchase), String(l.purchase_currency), n(l.fx_rate),
        n(l.freight_pct), n(l.customs_pct), c.landedUnit.toDecimalPlaces(4).toNumber(), n(l.margin_pct), sale.unit.toNumber(), sale.total.toNumber()];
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

type T = Awaited<ReturnType<typeof getTranslations>>;
const safeName = (s: string) => s.normalize("NFD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "document";

/** Matrice de conformité (administratif puis technique), Excel. */
async function complianceExport(id: string, t: T) {
  const rows = await dbAsCurrentUser(async (tx) => {
    const [opp] = await tx`SELECT id FROM opportunities WHERE id = ${id}`;
    if (!opp) return null;
    return tx`SELECT c.*, u.full_name AS owner_name FROM tender_compliance c LEFT JOIN users u ON u.id = c.owner_id WHERE c.opportunity_id = ${id} ORDER BY c.category, c.line_no`;
  });
  if (!rows) return new Response("Not found", { status: 404 });
  const buf = await writeWorkbook([{
    name: t("business.tabs.conformite"),
    header: [t("fields.category"), "#", t("fields.reference"), t("fields.requirement"), t("fields.eliminatory"), t("fields.status"), t("fields.response"), t("fields.evidence"), t("fields.owner_id"), t("fields.due_date")],
    rows: rows.map((c): Cell[] => [t(`enums.complianceCategory.${c.category}`), Number(c.line_no), (c.reference as string | null) ?? null, String(c.requirement), c.eliminatory ? t("common.yes") : t("common.no"),
      t(`enums.complianceStatus.${c.status}`), (c.response as string | null) ?? null, (c.evidence as string | null) ?? null, (c.owner_name as string | null) ?? null, c.due_date ? String(c.due_date instanceof Date ? c.due_date.toISOString().slice(0, 10) : c.due_date) : null]),
    widths: [14, 5, 14, 60, 10, 14, 50, 24, 20, 12],
  }]);
  return new Response(new Uint8Array(buf), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": 'attachment; filename="matrice-conformite.xlsx"', "Cache-Control": "private, no-store" } });
}

/** Demande de prix envoyée à chaque fournisseur : lignes du besoin (lot de la consultation), échéance, conditions. */
async function rfqDoc(id: string, rfqId: string, t: T, raw: boolean): Promise<{ doc: BrandedDoc; numeric: boolean[]; name: string } | null> {
  if (!UUID.test(rfqId)) return null;
  const today = await serverToday();
  return dbAsCurrentUser(async (tx, u) => {
    const [r] = await tx`SELECT r.*, r.due_date::text AS due_iso, o.title AS opp_title, o.country FROM rfqs r JOIN opportunities o ON o.id = r.opportunity_id WHERE r.id = ${rfqId} AND r.opportunity_id = ${id}`;
    if (!r) return null;
    const reqs = await tx`SELECT lot, line_no, reference, designation, quantity::text AS qty, unit, specs FROM requirements WHERE opportunity_id = ${id}
      AND (${r.lot as string | null}::text IS NULL OR lot = ${r.lot as string | null}) ORDER BY lot, line_no`;
    const sups = await tx`SELECT o.name FROM rfq_suppliers s JOIN organizations o ON o.id = s.supplier_org_id WHERE s.rfq_id = ${rfqId} ORDER BY o.name`;
    const [tenant] = await tx`SELECT name FROM tenants WHERE id = ${u.tenantId}`;
    const qty = (v: string) => (raw ? v : Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 4 }));
    return {
      name: safeName(`demande-de-prix-${r.title}`),
      numeric: [false, false, false, true, false],
      doc: {
        kind: t("business.consult.docKind"), title: String(r.title), reference: `DP-${String(r.id).slice(0, 8).toUpperCase()}`, date: today, issuer: String(tenant?.name ?? ""),
        recipient: { label: t("business.consult.recipients"), lines: sups.length ? [sups.map((s) => String(s.name)).join(", ")] : ["—"] },
        intro: [[t("business.consult.subject"), String(r.opp_title)], [t("fields.lot"), String(r.lot ?? t("business.consult.allLots"))],
          [t("business.consult.replyBy"), String(r.due_iso ?? "—")], [t("fields.country"), String(r.country ?? "")]],
        table: { header: [t("fields.lot"), "#", t("fields.designation"), t("fields.quantity"), t("fields.unit")],
          rows: reqs.map((q) => [String(q.lot), String(q.line_no), [q.reference ? `[${q.reference}] ` : "", String(q.designation), q.specs ? `\n${q.specs}` : ""].join(""), qty(String(q.qty)), String(q.unit)]),
          widths: [5, 4, 50, 8, 6], align: ["l", "l", "l", "r", "l"] },
        totals: [],
        notes: [{ title: t("fields.conditions"), text: String(r.conditions ?? "") }, { title: t("business.consult.expected"), text: t("business.consult.expectedText") }],
        draft: false, draftLabel: "", footer: `${t("business.consult.docKind")} DP-${String(r.id).slice(0, 8).toUpperCase()} · ${String(tenant?.name ?? "")}`,
      },
    };
  });
}

/** Offre client aux couleurs K'BIO : prix de vente seulement ; brouillon marqué tant que la version n'est pas validée. */
async function offerDoc(id: string, vid: string, t: T, raw: boolean): Promise<{ doc: BrandedDoc; numeric: boolean[]; name: string } | null> {
  if (!UUID.test(vid)) return null;
  const today = await serverToday();
  return dbAsCurrentUser(async (tx, u) => {
    const [v] = await tx`SELECT v.*, o.title AS opp_title, o.id AS opp_id, c.name AS client_name, c.address, c.city, c.country AS client_country
      FROM proposal_versions v JOIN proposals p ON p.id = v.proposal_id JOIN opportunities o ON o.id = p.opportunity_id LEFT JOIN organizations c ON c.id = o.client_org_id
      WHERE v.id = ${vid} AND p.opportunity_id = ${id}`;
    if (!v) return null;
    const lines = await tx`SELECT * FROM proposal_lines WHERE version_id = ${vid} ORDER BY line_no`;
    const [tenant] = await tx`SELECT name FROM tenants WHERE id = ${u.tenantId}`;
    const off = clientOffer(v as never, lines as never);
    const ccy = off.currency;
    const money = (x: string) => (raw ? x : `${Number(x).toLocaleString("fr-FR", { minimumFractionDigits: x.includes(".") ? x.split(".")[1]!.length : 0 })} ${ccy}`);
    const ref = `OFF-${String(v.opp_id).slice(0, 8).toUpperCase()}-V${v.version_no}`;
    const rows = off.lines.map((l) => [String(l.no), l.designation, raw ? l.quantity : Number(l.quantity).toLocaleString("fr-FR", { maximumFractionDigits: 4 }), l.unit ?? "", money(l.unitPrice), money(l.total)]);
    if (off.services) rows.push(["", t("business.offerDoc.services"), "", "", "", money(off.services)]);
    return {
      name: safeName(`offre-${ref}${v.status === "validee" ? "" : "-brouillon"}`),
      numeric: [false, false, true, false, true, true],
      doc: {
        kind: t("business.offerDoc.kind"), title: String(v.opp_title), reference: ref, date: today, issuer: String(tenant?.name ?? ""),
        recipient: { label: t("business.offerDoc.client"), lines: [String(v.client_name ?? "—"), String(v.address ?? ""), [v.city, v.client_country].filter(Boolean).join(", ")].filter(Boolean) },
        intro: [[t("business.offerDoc.version"), String(v.version_no)], [t("fields.currency"), ccy],
          [t("business.offerDoc.validity"), v.validity_days ? t("business.offerDoc.validityDays", { n: Number(v.validity_days) }) : ""]],
        table: { header: ["#", t("fields.designation"), t("fields.quantity"), t("fields.unit"), t("business.offerDoc.unitPrice"), t("fields.total")],
          rows, widths: [4, 46, 8, 6, 14, 15], align: ["l", "l", "r", "l", "r", "r"] },
        totals: [[t("business.offerDoc.totalHt"), money(off.total)]],
        notes: [{ title: t("business.offerDoc.conditions"), text: String(v.client_terms ?? "") }],
        draft: v.status !== "validee", draftLabel: t("business.offerDoc.draft"),
        footer: `${ref} · ${String(tenant?.name ?? "")}`,
      },
    };
  });
}
