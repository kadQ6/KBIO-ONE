"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { COMPLIANCE_STATUSES, complianceLink } from "@/lib/domain/tender";
import { comparisonPicks, loadComparisonData } from "@/lib/queries/business";
import { serverToday } from "@/lib/time/server";
import { resolveFx } from "@/lib/queries/fx";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();
const revalidateBiz = () => revalidatePath("/business", "layout");

/** Matrice de conformité : statut d'une exigence (saisie en ligne). */
export async function setComplianceStatusAction(id: string, status: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const s = z.enum(COMPLIANCE_STATUSES).parse(status);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE tender_compliance SET status = ${s} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidateBiz();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/**
 * Audit 2026-12 : fournisseur explicitement retenu pour un besoin (distinct du moins-disant). quoteId vide = retirer la décision.
 * Contrôles en base (0050) : devis validé de la même opportunité, ligne rapprochée validée hors option ; auteur et date tracés.
 */
export async function selectQuoteForRequirementAction(requirementId: string, quoteId: string | null): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const q = quoteId ? uuid.parse(quoteId) : null;
    const res = await dbAsCurrentUser((tx) => tx`UPDATE requirements SET selected_quote_id = ${q} WHERE id = ${uuid.parse(requirementId)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidateBiz();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Matrice technique générée depuis les lignes de besoin, sans ressaisie (lignes déjà reprises ignorées). */
export async function generateTechnicalComplianceAction(oppId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const id = uuid.parse(oppId);
    const n = await dbAsCurrentUser(async (tx, u) => {
      const reqs = await tx`SELECT r.id, r.lot, r.line_no, r.reference, r.designation, r.specs FROM requirements r
        WHERE r.opportunity_id = ${id} AND NOT EXISTS (SELECT 1 FROM tender_compliance c WHERE c.requirement_id = r.id) ORDER BY r.lot, r.line_no`;
      if (reqs.length === 0) return 0;
      const [m] = await tx`SELECT coalesce(max(line_no), 0)::int AS n FROM tender_compliance WHERE opportunity_id = ${id} AND category = 'technique'`;
      let line = Number(m!.n);
      for (const r of reqs) {
        const text = [`${r.lot}.${r.line_no} ${r.designation}`, r.specs ? String(r.specs) : null].filter(Boolean).join("\n").slice(0, 2000);
        await tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, reference, requirement, requirement_id)
          VALUES (${u.tenantId}, ${id}, 'technique', ${++line}, ${(r.reference as string | null) ?? null}, ${text}, ${r.id})`;
      }
      return reqs.length;
    });
    revalidateBiz();
    return { ok: true, data: { count: String(n) } };
  } catch (e) {
    return mapError(e);
  }
}

const consultationSchema = z.object({
  title: z.string().trim().min(1).max(300),
  lot: z.string().trim().max(50).optional().transform((v) => v || null),
  due_date: z.union([z.iso.date(), z.literal("")]).optional().transform((v) => v || null),
  conditions: z.string().trim().max(5000).optional().transform((v) => v || null),
  suppliers: z.array(z.uuid()).min(1).max(50),
});

/** Consultation multi-fournisseurs depuis un besoin : une consultation, N fournisseurs (à envoyer), en une transaction. */
export async function createConsultationAction(oppId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const id = uuid.parse(oppId);
    const p = consultationSchema.safeParse({
      title: form.get("title"), lot: form.get("lot") ?? "", due_date: form.get("due_date") ?? "", conditions: form.get("conditions") ?? "",
      suppliers: [...new Set(form.getAll("suppliers").map(String))],
    });
    if (!p.success) return { error: p.error.issues.some((i) => i.path[0] === "suppliers") ? "business.consult.needSupplier" : "errors.validation" };
    const rfq = await dbAsCurrentUser(async (tx, u) => {
      const [r] = await tx`INSERT INTO rfqs (tenant_id, opportunity_id, title, lot, due_date, conditions)
        VALUES (${u.tenantId}, ${id}, ${p.data.title}, ${p.data.lot}, ${p.data.due_date}, ${p.data.conditions}) RETURNING id`;
      for (const s of p.data.suppliers) {
        await tx`INSERT INTO rfq_suppliers (tenant_id, rfq_id, supplier_org_id) VALUES (${u.tenantId}, ${r!.id}, ${s})`;
      }
      return String(r!.id);
    });
    revalidateBiz();
    return { ok: true, data: { rfqId: rfq } };
  } catch (e) {
    return mapError(e);
  }
}

/**
 * Conversion sans ressaisie : devis fournisseur validé → bon de commande « demande » sur le projet issu de l'opportunité.
 * Lignes hors options, prix unitaire net de remise ; idempotent (un seul BC non annulé par devis).
 */
export async function orderFromQuoteAction(quoteId: string): Promise<ActionState> {
  try {
    await requireCapability("purchases.edit");
    const id = uuid.parse(quoteId);
    const poId = await dbAsCurrentUser(async (tx, u) => {
      const [q] = await tx`SELECT q.id, q.status, q.currency, q.quote_ref, q.supplier_org_id, o.project_id, p.currency AS project_currency
        FROM supplier_quotes q JOIN opportunities o ON o.id = q.opportunity_id LEFT JOIN projects p ON p.id = o.project_id WHERE q.id = ${id}`;
      if (!q) throw Object.assign(new Error("not found"), { code: "QUOTE_MISSING" });
      if (q.status !== "valide") throw Object.assign(new Error("quote"), { code: "QUOTE_NOT_VALID" });
      if (!q.project_id) throw Object.assign(new Error("project"), { code: "QUOTE_NO_PROJECT" });
      const [existing] = await tx`SELECT id FROM purchase_orders WHERE source_quote_id = ${id} AND status <> 'annulee' LIMIT 1`;
      if (existing) return String(existing.id);
      const lines = await tx`SELECT line_no, reference, designation, quantity::text AS quantity, unit,
          round(unit_price * (1 - discount_pct / 100), 4)::text AS unit_price, tax_pct::text AS tax_pct
        FROM quote_lines WHERE quote_id = ${id} AND NOT is_option ORDER BY line_no`;
      if (lines.length === 0) throw Object.assign(new Error("lines"), { code: "QUOTE_NO_LINES" });
      const today = new Date().toISOString().slice(0, 10);
      const fx = await resolveFx(tx, String(q.currency).trim(), String(q.project_currency).trim(), today);
      const base = (q.quote_ref ? `BC-${String(q.quote_ref)}` : `BC-${today.replaceAll("-", "")}-${id.slice(0, 6)}`).slice(0, 90);
      const [dup] = await tx`SELECT count(*)::int AS n FROM purchase_orders WHERE reference LIKE ${base + "%"}`;
      const reference = Number(dup!.n) === 0 ? base : `${base}-${Number(dup!.n) + 1}`;
      const [po] = await tx`INSERT INTO purchase_orders (tenant_id, project_id, supplier_org_id, reference, currency, fx_rate, fx_date, fx_source, budget_category, source_quote_id)
        VALUES (${u.tenantId}, ${q.project_id}, ${q.supplier_org_id}, ${reference}, ${q.currency}, ${fx.fx_rate}, ${fx.fx_date}, ${fx.fx_source}, 'equipement', ${id}) RETURNING id`;
      let n = 0;
      for (const l of lines) {
        await tx`INSERT INTO po_lines (tenant_id, po_id, line_no, reference, designation, quantity, unit, unit_price, tax_pct)
          VALUES (${u.tenantId}, ${po!.id}, ${++n}, ${l.reference}, ${l.designation}, ${l.quantity}, ${l.unit}, ${l.unit_price}, ${l.tax_pct})`;
      }
      return String(po!.id);
    });
    revalidateBiz();
    revalidatePath("/purchases", "layout");
    return { ok: true, data: { href: `/purchases/orders/${poId}` } };
  } catch (e) {
    return mapError(e);
  }
}

/**
 * Comparatif → matrice (2026-12-12) : pour les exigences techniques encore « à vérifier » reprises d'un besoin,
 * réponse = matériel du fournisseur RETENU (si vide) et statut = conformité déclarée par le fournisseur (si renseignée).
 * Audit 2026-12 : le moins-disant non retenu n'est jamais appliqué (complianceLink ne renvoie rien pour lui).
 * Ne touche jamais une exigence déjà qualifiée.
 */
export async function applyComparisonToComplianceAction(oppId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const id = uuid.parse(oppId);
    const n = await dbAsCurrentUser(async (tx) => {
      const [opp] = await tx`SELECT currency FROM opportunities WHERE id = ${id}`;
      if (!opp) return 0;
      const picks = comparisonPicks(await loadComparisonData(tx, id), String(opp.currency), await serverToday());
      const items = await tx`SELECT id, status, response, requirement_id FROM tender_compliance
        WHERE opportunity_id = ${id} AND category = 'technique' AND status = 'a_verifier' AND requirement_id IS NOT NULL`;
      let count = 0;
      for (const it of items) {
        const link = complianceLink("a_verifier", picks.get(String(it.requirement_id)) ?? null);
        if (!link.response) continue;
        await tx`UPDATE tender_compliance SET response = coalesce(nullif(response, ''), ${link.response}),
          status = ${link.suggested ?? "a_verifier"} WHERE id = ${it.id}`;
        count++;
      }
      return count;
    });
    revalidateBiz();
    return { ok: true, data: { count: String(n) } };
  } catch (e) {
    return mapError(e);
  }
}
