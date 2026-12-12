"use server";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import type { Tx } from "@/lib/db/context";
import { lineCosting, proposalTotals } from "@/lib/domain/costing";
import { EXPENSE_STATUSES, PAYMENT_METHODS, PO_STATUSES, VAT_RECOVERY_STATUSES, bankDedupeKeys, parseBankStatement } from "@/lib/domain/finance";
import { D, currencyDecimals, roundMoney, type Num } from "@/lib/domain/money";
import { resolveFx } from "@/lib/queries/fx";
import { readSpreadsheet } from "@/lib/spreadsheet";
import { MAX_UPLOAD_BYTES, detectInboxKind, detectKind, putObject } from "@/lib/storage";
import { mapError, type ActionState } from "./result";
import { serverToday } from "@/lib/time/server";

const uuid = z.uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().trim().transform((v) => v.replace(/\s/g, "").replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,2})?$/)).refine((v) => Number(v) > 0);
const forbidden = () => Object.assign(new Error("forbidden"), { code: "42501" });
const refresh = () => { revalidatePath("/projects", "layout"); revalidatePath("/finance", "layout"); revalidatePath("/purchases"); };

async function run(fn: () => Promise<ActionState | void>): Promise<ActionState> {
  try {
    const r = await fn();
    refresh();
    return r ?? { ok: true };
  } catch (e) {
    if ((e as { code?: string })?.code === "NOOFFER") return { error: "finance.budget.noOffer" };
    return mapError(e);
  }
}

/* ---------------------------------------------------------------- Achats */

export async function setPoStatusAction(poId: string, status: string): Promise<ActionState> {
  return run(async () => {
    const s = z.enum(PO_STATUSES).parse(status);
    await requireCapability(s === "approuvee" ? "purchases.approve" : s === "envoyee" ? "purchases.send" : "purchases.edit");
    const res = await dbAsCurrentUser((tx) => s === "envoyee"
      ? tx`UPDATE purchase_orders SET status = ${s}, ordered_on = coalesce(ordered_on, current_date) WHERE id = ${uuid.parse(poId)}`
      : tx`UPDATE purchase_orders SET status = ${s} WHERE id = ${uuid.parse(poId)}`);
    if (res.count === 0) throw forbidden();
  });
}

/* ---------------------------------------------------- Tableau achats : édition en cellule */

const PO_LINE_CELLS = {
  designation: z.string().trim().min(1).max(1000),
  unit: z.string().trim().max(30).transform((v) => v || null),
  quantity: z.string().trim().transform((v) => v.replace(/\s/g, "").replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/)).refine((v) => Number(v) > 0),
  unit_price: z.string().trim().transform((v) => v.replace(/\s/g, "").replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/)),
  tax_pct: z.string().trim().transform((v) => v.replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/)).refine((v) => Number(v) <= 100),
} as const;
export type PoLineCell = keyof typeof PO_LINE_CELLS;

/** Modifie une cellule d'une ligne de commande (demande non approuvée uniquement : contrôlé en base). */
export async function updatePoLineCellAction(lineId: string, field: string, value: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("purchases.edit");
    const f = z.enum(Object.keys(PO_LINE_CELLS) as [PoLineCell, ...PoLineCell[]]).parse(field);
    const parsed = PO_LINE_CELLS[f].safeParse(value ?? "");
    if (!parsed.success) return { error: "purchases.grid.invalid" };
    const id = uuid.parse(lineId);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE po_lines SET ${tx({ [f]: parsed.data })} WHERE id = ${id}`);
    if (res.count === 0) throw forbidden();
  });
}

/* ---------------------------------------------------- TVA récupérable */

const vatSchema = z.object({
  status: z.enum(VAT_RECOVERY_STATUSES),
  declared_period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullish().or(z.literal("")).transform((v) => v || null),
  recovered_on: day.nullish().or(z.literal("")).transform((v) => v || null),
  notes: z.string().trim().max(2000).nullish().transform((v) => v || null),
});

/** Règles communes du suivi de TVA : période exigée si déclarée, date exigée si récupérée. */
function checkVat(v: z.output<typeof vatSchema>): ActionState | null {
  if (v.status === "declaree" && !v.declared_period) return { error: "finance.vat.periodRequired" };
  if (v.status === "recuperee" && !v.recovered_on) return { error: "finance.vat.dateRequired" };
  return null;
}

/**
 * Écrit le suivi de TVA d'éléments de `vat_items` (factures fournisseur validées avec TVA, notes de frais approuvées/remboursées avec TVA).
 * Une instruction par source (contrainte d'unicité distincte) ; renvoie le nombre de lignes écrites. `keep` : notes conservées (mise à jour groupée).
 */
async function upsertVat(tx: Tx, ids: string[], v: z.output<typeof vatSchema>, keep: boolean): Promise<number> {
  // Mise à jour groupée : période conservée si non fournie, notes inchangées ; unitaire : tout est remplacé
  const set = (col: "invoice_id" | "expense_id") => keep
    ? tx`ON CONFLICT (${tx(col)}) DO UPDATE SET status = EXCLUDED.status,
        declared_period = CASE WHEN EXCLUDED.status = 'a_recuperer' THEN NULL ELSE coalesce(EXCLUDED.declared_period, vat_recoveries.declared_period) END,
        recovered_on = EXCLUDED.recovered_on`
    : tx`ON CONFLICT (${tx(col)}) DO UPDATE SET status = EXCLUDED.status, declared_period = EXCLUDED.declared_period,
        recovered_on = EXCLUDED.recovered_on, notes = EXCLUDED.notes`;
  const inv = await tx`INSERT INTO vat_recoveries (tenant_id, invoice_id, status, declared_period, recovered_on, notes)
    SELECT x.tenant_id, x.id, ${v.status}, ${v.declared_period}, ${v.recovered_on}, ${keep ? null : v.notes}::text FROM vat_items x
    WHERE x.source = 'facture' AND x.id = ANY(${ids}::uuid[]) ${set("invoice_id")}`;
  const exp = await tx`INSERT INTO vat_recoveries (tenant_id, expense_id, status, declared_period, recovered_on, notes)
    SELECT x.tenant_id, x.id, ${v.status}, ${v.declared_period}, ${v.recovered_on}, ${keep ? null : v.notes}::text FROM vat_items x
    WHERE x.source = 'note' AND x.id = ANY(${ids}::uuid[]) ${set("expense_id")}`;
  return inv.count + exp.count;
}

/** Suivi de la TVA récupérable d'une facture fournisseur validée ou d'une note de frais approuvée (création ou mise à jour). */
export async function setVatRecoveryAction(itemId: string, input: z.input<typeof vatSchema>): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const v = vatSchema.parse(input);
    const err = checkVat(v);
    if (err) return err;
    const n = await dbAsCurrentUser((tx) => upsertVat(tx, [uuid.parse(itemId)], v, false));
    if (n === 0) throw forbidden();
  });
}

/**
 * Mise à jour groupée du suivi de TVA (déclaration d'une période, remboursement reçu, TVA écartée) sur une sélection de factures
 * fournisseur et de notes de frais avec TVA. Les notes existantes sont conservées ; les éléments hors périmètre (RLS, statut) sont ignorés.
 */
export async function setVatRecoveryBulkAction(itemIds: string[], input: z.input<typeof vatSchema>): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const ids = z.array(uuid).min(1).max(500).safeParse([...new Set(itemIds)]);
    if (!ids.success) return { error: "finance.vat.noSelection" };
    const v = vatSchema.parse(input);
    const err = checkVat(v);
    if (err) return err;
    const n = await dbAsCurrentUser((tx) => upsertVat(tx, ids.data, v, true));
    if (n === 0) return { error: "finance.vat.noneUpdated" };
  });
}

const DELETABLE = {
  poLine: { table: "po_lines", cap: "purchases.edit" }, purchaseOrder: { table: "purchase_orders", cap: "purchases.edit" },
  receipt: { table: "receipts", cap: "purchases.edit" }, budgetLine: { table: "budget_lines", cap: "finance.edit" },
  invoice: { table: "invoices", cap: "finance.edit" }, expense: { table: "expenses", cap: "finance.edit" },
  allocation: { table: "payment_allocations", cap: "finance.edit" }, payment: { table: "payments", cap: "finance.edit" },
  invoiceLine: { table: "invoice_lines", cap: "finance.edit" },
  payrollRun: { table: "payroll_runs", cap: "finance.edit" }, payrollPayment: { table: "payroll_payments", cap: "finance.edit" },
  payrollLine: { table: "payroll_lines", cap: "finance.edit" },
} as const;

/** Suppression contrôlée en base (demandes, brouillons, réceptions, affectations, paiements non rapprochés ; jamais une pièce validée). */
export async function deleteFinanceRowAction(kind: keyof typeof DELETABLE, id: string): Promise<ActionState> {
  return run(async () => {
    const d = DELETABLE[z.enum(Object.keys(DELETABLE) as [keyof typeof DELETABLE]).parse(kind)];
    await requireCapability(d.cap);
    const res = await dbAsCurrentUser((tx) => tx`DELETE FROM ${tx(d.table)} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) throw forbidden();
  });
}

/* ---------------------------------------------------------------- Lignes de facture */

/** Facture fournisseur brouillon sans ligne : reprend les lignes reçues et non encore facturées de sa commande. */
export async function invoiceLinesFromPoAction(invoiceId: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const n = await dbAsCurrentUser(async (tx, u) => {
      const [inv] = await tx`SELECT id, po_id, status, direction FROM invoices WHERE id = ${uuid.parse(invoiceId)}`;
      if (!inv || !inv.po_id || inv.status !== "brouillon" || inv.direction !== "fournisseur") throw forbidden();
      const [has] = await tx`SELECT count(*)::int AS n FROM invoice_lines WHERE invoice_id = ${inv.id}`;
      if (has!.n > 0) return 0;
      const lines = await tx`SELECT l.id, l.line_no, l.designation, l.unit, l.unit_price, l.tax_pct,
          l.received_qty - coalesce((SELECT sum(il.quantity) FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
            WHERE il.po_line_id = l.id AND i.status = 'validee' AND i.kind = 'facture'), 0) AS todo
        FROM po_lines l WHERE l.po_id = ${inv.po_id} ORDER BY l.line_no`;
      let k = 0;
      for (const l of lines) {
        if (Number(l.todo) <= 0) continue;
        await tx`INSERT INTO invoice_lines ${tx({ tenant_id: u.tenantId, invoice_id: inv.id, position: Number(l.line_no) * 10, description: l.designation, quantity: l.todo,
          unit: l.unit, unit_price: l.unit_price, tax_pct: l.tax_pct, po_line_id: l.id })}`;
        k++;
      }
      return k;
    });
    if (n === 0) return { error: "finance.invoices.lines.nothingToBill" };
  });
}

/* ---------------------------------------------------------- Paie détaillée */

/**
 * Préremplit le détail d'un versement de paie : une ligne par salarié de l'entité en poste sur le mois, au dernier coût mensuel RH
 * (brut, charges, autres) dans la devise du versement. Les salariés déjà présents ne sont pas modifiés ; tout reste corrigeable.
 */
export async function prefillPayrollLinesAction(runId: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const id = uuid.parse(runId);
    const n = await dbAsCurrentUser(async (tx) => {
      const [r] = await tx`SELECT id, legal_entity_id, period, currency FROM payroll_runs WHERE id = ${id}`;
      if (!r) throw forbidden();
      const res = await tx`INSERT INTO payroll_lines (tenant_id, run_id, legal_entity_id, person_id, gross_salary, employer_charges, other_costs)
        SELECT p.tenant_id, ${id}, ${r.legal_entity_id}, p.id, c.gross_salary, c.employer_charges, c.other_costs
        FROM hr_people p JOIN LATERAL (SELECT * FROM hr_cost_rates c WHERE c.person_id = p.id AND c.effective_from <= ${r.period}
          ORDER BY c.effective_from DESC LIMIT 1) c ON c.currency = ${r.currency}
        WHERE p.employer_entity_id = ${r.legal_entity_id} AND p.archived_at IS NULL
          AND (p.start_on IS NULL OR p.start_on < (${r.period}::date + interval '1 month')) AND (p.end_on IS NULL OR p.end_on >= ${r.period})
          AND NOT EXISTS (SELECT 1 FROM payroll_lines l WHERE l.run_id = ${id} AND l.person_id = p.id)`;
      return res.count;
    });
    if (n === 0) return { error: "finance.payroll.lines.nothingToPrefill" };
  });
}

/** Rattache une facture fournisseur à l'intervenant externe qu'elle rémunère (ou retire le rattachement). */
export async function setInvoicePersonAction(invoiceId: string, personId: string | null): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const inv = uuid.parse(invoiceId);
    const person = personId ? uuid.parse(personId) : null;
    await dbAsCurrentUser(async (tx) => {
      if (!person) { await tx`DELETE FROM invoice_people WHERE invoice_id = ${inv}`; return; }
      const res = await tx`INSERT INTO invoice_people (tenant_id, invoice_id, person_id) SELECT i.tenant_id, i.id, ${person} FROM invoices i WHERE i.id = ${inv}
        ON CONFLICT (invoice_id) DO UPDATE SET person_id = EXCLUDED.person_id`;
      if (res.count === 0) throw forbidden();
    });
  });
}

/* ---------------------------------------------------------------- Budget */

/** Nouvelle révision : vide, copie de la dernière, ou initialisée depuis l'offre validée à l'origine du projet. */
export async function createBudgetAction(projectId: string, mode: "empty" | "copy" | "offer"): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const p = uuid.parse(projectId);
    const m = z.enum(["empty", "copy", "offer"]).parse(mode);
    const bid = randomUUID();
    await dbAsCurrentUser(async (tx, u) => {
      const [proj] = await tx`SELECT id, currency, source_proposal_version_id FROM projects WHERE id = ${p}`;
      if (!proj) throw forbidden();
      const [last] = await tx`SELECT id, revision_no FROM budgets WHERE project_id = ${p} ORDER BY revision_no DESC LIMIT 1`;
      await tx`INSERT INTO budgets ${tx({ id: bid, tenant_id: u.tenantId, project_id: p, revision_no: last ? Number(last.revision_no) + 1 : 0, currency: proj.currency,
        source_proposal_version_id: m === "offer" ? proj.source_proposal_version_id : null })}`;
      if (m === "copy" && last) {
        await tx`INSERT INTO budget_lines (tenant_id, budget_id, category, label, amount, month)
                 SELECT tenant_id, ${bid}, category, label, amount, month FROM budget_lines WHERE budget_id = ${last.id}`;
      }
      if (m === "offer") {
        if (!proj.source_proposal_version_id) throw Object.assign(new Error("NOOFFER"), { code: "NOOFFER" });
        const [o] = await tx`SELECT app.project_source_offer(${p}) AS offer`;
        const offer = o?.offer as { version: Record<string, string>; lines: Record<string, string>[] } | null;
        if (!offer) throw Object.assign(new Error("NOOFFER"), { code: "NOOFFER" });
        const v = offer.version, lines = offer.lines;
        if (v.currency !== proj.currency) throw Object.assign(new Error("FX"), { code: "FXMISS" });
        // Montants arrondis selon la devise du projet (DJF : sans décimale)
        const money = (x: Num | undefined) => roundMoney(D(x), String(proj.currency)).toFixed(currencyDecimals(String(proj.currency)));
        const rows: { category: string; label: string; amount: string }[] = lines.map((l) => ({
          category: "equipement", label: String(l.designation), amount: money(lineCosting(l as never).cost),
        }));
        const t = proposalTotals(v as never, lines as never);
        if (D(v.mobilisation_cost).gt(0)) rows.push({ category: "mobilisation", label: "Mobilisation", amount: money(v.mobilisation_cost) });
        if (D(v.personnel_cost).gt(0)) rows.push({ category: "personnel", label: "Personnel", amount: money(v.personnel_cost) });
        if (D(v.other_cost).gt(0)) rows.push({ category: "autre", label: "Autres coûts", amount: money(v.other_cost) });
        if (t.risk.gt(0)) rows.push({ category: "risque", label: "Provision risque", amount: money(t.risk) });
        for (const r of rows) await tx`INSERT INTO budget_lines ${tx({ tenant_id: u.tenantId, budget_id: bid, ...r })}`;
      }
    });
    return { ok: true, data: { id: bid } };
  });
}

export async function validateBudgetAction(budgetId: string, reason: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const r = z.string().trim().max(1000).parse(reason ?? "");
    const res = await dbAsCurrentUser((tx, u) => tx`UPDATE budgets SET status = 'valide', reason = ${r || null}, validated_by = ${u.userId}, validated_at = now()
      WHERE id = ${uuid.parse(budgetId)} AND status = 'brouillon' AND EXISTS (SELECT 1 FROM budget_lines WHERE budget_id = ${budgetId})`);
    if (res.count === 0) return { error: "finance.budget.emptyOrLocked" };
  });
}

/* ---------------------------------------------------------------- Factures, frais, paiements */

export async function setInvoiceStatusAction(id: string, status: "validee" | "annulee"): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const s = z.enum(["validee", "annulee"]).parse(status);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE invoices SET status = ${s} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) throw forbidden();
  });
}

export async function setExpenseStatusAction(id: string, status: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const s = z.enum(EXPENSE_STATUSES).parse(status);
    const res = await dbAsCurrentUser((tx) => s === "remboursee"
      ? tx`UPDATE expenses SET status = ${s}, reimbursed_on = coalesce(reimbursed_on, current_date) WHERE id = ${uuid.parse(id)} AND status = 'approuvee'`
      : tx`UPDATE expenses SET status = ${s} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) throw forbidden();
  });
}

const payInput = z.object({
  amount: money, paid_on: day,
  method: z.enum(PAYMENT_METHODS).nullish().or(z.literal("")).transform((v) => v || null),
  reference: z.string().trim().max(200).nullish().transform((v) => v || null),
  bank_account_id: z.uuid().nullish().or(z.literal("")).transform((v) => v || null),
});

/** Paiement (total ou partiel) d'une facture : crée le paiement et son affectation (taux à la date de paiement). */
export async function recordInvoicePaymentAction(invoiceId: string, input: z.input<typeof payInput>): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const d = payInput.parse(input);
    const i = uuid.parse(invoiceId);
    await dbAsCurrentUser(async (tx, u) => {
      const [inv] = await tx`SELECT i.*, p.legal_entity_id, p.currency AS project_currency FROM invoices i JOIN projects p ON p.id = i.project_id WHERE i.id = ${i}`;
      if (!inv) throw forbidden();
      const fx = await resolveFx(tx, String(inv.currency), String(inv.project_currency), d.paid_on);
      const pid = randomUUID();
      await tx`INSERT INTO payments ${tx({
        id: pid, tenant_id: u.tenantId, legal_entity_id: inv.legal_entity_id, direction: inv.direction === "client" ? "encaissement" : "decaissement",
        org_id: inv.org_id, paid_on: d.paid_on, currency: inv.currency, amount: d.amount, method: d.method, reference: d.reference ?? inv.number,
        bank_account_id: d.bank_account_id,
      })}`;
      await tx`INSERT INTO payment_allocations ${tx({ tenant_id: u.tenantId, payment_id: pid, invoice_id: i, amount: d.amount, ...fx })}`;
    });
  });
}

/** Affecte (tout ou partie) un paiement existant — avance ou paiement non affecté — à une facture. */
export async function allocatePaymentAction(paymentId: string, invoiceId: string, amount: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const a = money.parse(amount);
    await dbAsCurrentUser(async (tx, u) => {
      const [row] = await tx`SELECT p.paid_on::text AS paid_on, i.currency, pr.currency AS project_currency FROM payments p, invoices i JOIN projects pr ON pr.id = i.project_id
        WHERE p.id = ${uuid.parse(paymentId)} AND i.id = ${uuid.parse(invoiceId)}`;
      if (!row) throw forbidden();
      const fx = await resolveFx(tx, String(row.currency), String(row.project_currency), String(row.paid_on));
      await tx`INSERT INTO payment_allocations ${tx({ tenant_id: u.tenantId, payment_id: paymentId, invoice_id: invoiceId, amount: a, ...fx })}`;
    });
  });
}

/* ---------------------------------------------------------------- Banque */

/** Import de relevé (CSV/XLSX) : original conservé, lignes dédoublonnées (réimport sans doublon). */
export async function importBankStatementAction(accountId: string, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("finance.edit");
    const a = uuid.parse(accountId);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "business.import.badFile" };
    if (file.size > MAX_UPLOAD_BYTES) return { error: "business.import.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    const filename = path.basename(file.name).slice(0, 300);
    const kind = detectKind(filename, buf);
    if (kind !== "csv" && kind !== "xlsx") return { error: "business.import.badFile" };
    const sheets = await readSpreadsheet(kind, buf);
    const parsed = parseBankStatement(sheets.find((s) => s.rows.length > 0)?.rows ?? []);
    if (parsed.lines.length === 0) return { error: "finance.bank.noLines" };
    const keys = bankDedupeKeys(parsed.lines);
    const inserted = await dbAsCurrentUser(async (tx, u) => {
      const [acc] = await tx`SELECT id FROM bank_accounts WHERE id = ${a}`;
      if (!acc) throw forbidden();
      const { key, hash } = await putObject(u.tenantId, buf);
      await tx`INSERT INTO documents (tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
               VALUES (${u.tenantId}, ${filename}, ${kind === "csv" ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}, ${buf.length}, ${hash}, ${key}, 'releve_bancaire')
               ON CONFLICT (tenant_id, sha256) DO NOTHING`;
      const [doc] = await tx`SELECT id FROM documents WHERE sha256 = ${hash}`;
      let n = 0;
      for (const [i, l] of parsed.lines.entries()) {
        const r = await tx`INSERT INTO bank_transactions ${tx({
          tenant_id: u.tenantId, bank_account_id: a, booked_on: l.booked_on, amount: l.amount, label: l.label, reference: l.reference,
          dedupe_key: keys[i]!, document_id: doc?.id ?? null,
        })} ON CONFLICT (bank_account_id, dedupe_key) DO NOTHING`;
        n += r.count;
      }
      return n;
    });
    refresh();
    return { ok: true, data: { inserted: String(inserted), duplicates: String(parsed.lines.length - inserted), errors: String(parsed.errors) } };
  } catch (e) {
    return mapError(e);
  }
}

/** Rapprochement d'une ligne bancaire avec un paiement tiers, ou une paie (identifiant préfixé « paie: »). Sans paiement : annulation. */
export async function reconcileAction(transactionId: string, paymentId: string | null): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const t = uuid.parse(transactionId);
    const payroll = paymentId?.startsWith("paie:") ? uuid.parse(paymentId.slice(5)) : null;
    const p = paymentId && !payroll ? uuid.parse(paymentId) : null;
    const res = await dbAsCurrentUser((tx) => payroll
      ? tx`UPDATE bank_transactions SET payroll_payment_id = ${payroll} WHERE id = ${t} AND payment_id IS NULL AND payroll_payment_id IS NULL`
      : p
        ? tx`UPDATE bank_transactions SET payment_id = ${p} WHERE id = ${t} AND payment_id IS NULL AND payroll_payment_id IS NULL`
        : tx`UPDATE bank_transactions SET payment_id = NULL, payroll_payment_id = NULL, reconciled_by = NULL, reconciled_at = NULL WHERE id = ${t}`);
    if (res.count === 0) throw forbidden();
  });
}

/** Facture fournisseur saisie à tort pour la paie → versement de paie (paiements et rapprochements repris ; facture et commande annulées). */
export async function invoiceToPayrollAction(invoiceId: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    await requireCapability("hr.costs");
    await dbAsCurrentUser((tx) => tx`SELECT app.invoice_to_payroll(${uuid.parse(invoiceId)})`);
    revalidatePath("/resources");
  });
}

/* ---------------------------------------------------------------- Clôture */

export async function closeMonthAction(entityId: string, month: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const m = z.string().regex(/^\d{4}-\d{2}$/).parse(month);
    if (`${m}-01` >= (await serverToday()).slice(0, 7) + "-01") return { error: "finance.close.future" };
    await dbAsCurrentUser((tx, u) => tx`INSERT INTO period_closures (tenant_id, legal_entity_id, month) VALUES (${u.tenantId}, ${uuid.parse(entityId)}, ${`${m}-01`})`);
  });
}

/* ================================================================ Justificatif de note de frais (2026-12-11) */
const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Joint (ou remplace) le justificatif d'une note de frais : PDF ou photo (JPEG, PNG, WebP), vérifiés par signature binaire, 10 Mo max.
 * Même fichier = même document (dédoublonnage SHA-256). Refusé sur une note rejetée, ou remboursée qui a déjà son justificatif.
 */
export async function uploadExpenseReceiptAction(expenseId: string, form: FormData): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const id = uuid.parse(expenseId);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "finance.receipt.badFile" };
    if (file.size > RECEIPT_MAX_BYTES) return { error: "business.import.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    const kind = detectInboxKind(file.name, buf);
    if (!kind || !(kind.mime === "application/pdf" || kind.mime.startsWith("image/"))) return { error: "finance.receipt.badFile" };
    const res = await dbAsCurrentUser(async (tx, u) => {
      const [e] = await tx`SELECT status, document_id FROM expenses WHERE id = ${id} FOR UPDATE`;
      if (!e) return "forbidden";
      if (e.status === "rejetee" || (e.status === "remboursee" && e.document_id)) return "locked";
      const { key, hash } = await putObject(u.tenantId, buf);
      const base = path.basename(file.name, path.extname(file.name)).slice(0, 200) || "justificatif";
      await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category, created_by)
        VALUES (${randomUUID()}, ${u.tenantId}, ${`${base}.${kind.ext}`}, ${kind.mime}, ${buf.length}, ${hash}, ${key}, 'justificatif_frais', ${u.userId})
        ON CONFLICT (tenant_id, sha256) DO NOTHING`;
      const [doc] = await tx`SELECT id FROM documents WHERE sha256 = ${hash}`;
      if (!doc) return "forbidden";
      await tx`UPDATE expenses SET document_id = ${String(doc.id)} WHERE id = ${id}`;
      return "ok";
    });
    if (res === "locked") return { error: "finance.receipt.locked" };
    if (res !== "ok") throw forbidden();
  });
}

/** Retire le justificatif d'une note encore soumise (le document reste archivé, il n'est plus rattaché). */
export async function removeExpenseReceiptAction(expenseId: string): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const r = await dbAsCurrentUser((tx) => tx`UPDATE expenses SET document_id = NULL WHERE id = ${uuid.parse(expenseId)} AND status = 'soumise' AND document_id IS NOT NULL`);
    if (r.count === 0) return { error: "finance.receipt.locked" };
  });
}
