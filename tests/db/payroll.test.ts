import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let project: string, paie: string, po: string, inv: string, pay: string, bankTx: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); paie = randomUUID(); po = randomUUID(); inv = randomUUID(); pay = randomUUID(); bankTx = randomUUID();
  const pl = randomUUID(), bank = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${paie}, ${f.tenantA}, '[FICTIF] Paie (salaires et charges sociales)', '{fournisseur}')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"PAY-" + randomUUID().slice(0, 6).toUpperCase()}, 'Paie saisie à tort', ${f.entityA}, 'vente', 'EUR')`;
    await tx`INSERT INTO bank_accounts (id, tenant_id, legal_entity_id, name, currency, opening_date) VALUES (${bank}, ${f.tenantA}, ${f.entityA}, 'Compte [FICTIF]', 'EUR', '2026-01-01')`;
  });
  // Saisie erronée : commande « paie salaire » reçue, facture fournisseur validée, paiement partiel rapproché en banque
  await A(f.users.financeA, async (tx) => {
    await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${po}, ${f.tenantA}, ${project}, ${paie}, ${"PO-PAIE-" + randomUUID().slice(0, 6)}, 'EUR')`;
    await tx`INSERT INTO po_lines (id, tenant_id, po_id, line_no, designation, quantity, unit_price) VALUES (${pl}, ${f.tenantA}, ${po}, 1, 'Paie salaire', 1, 1685.23)`;
  });
  await A(f.users.adminA, async (tx) => {
    await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`;
    await tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = '2026-09-01' WHERE id = ${po}`;
    await tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${f.tenantA}, ${pl}, '2026-09-30', 1)`;
  });
  await A(f.users.financeA, async (tx) => {
    await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, po_id, number, issue_date, currency, amount_ht, status)
      VALUES (${inv}, ${f.tenantA}, ${project}, 'fournisseur', ${paie}, ${po}, 'BULLETINS-2026-09', '2026-09-30', 'EUR', 1685.23, 'validee')`;
    await tx`INSERT INTO payments (id, tenant_id, legal_entity_id, direction, org_id, paid_on, currency, amount, bank_account_id, reference)
      VALUES (${pay}, ${f.tenantA}, ${f.entityA}, 'decaissement', ${paie}, '2026-10-02', 'EUR', 982.95, ${bank}, 'VIR SALAIRES 09')`;
    await tx`INSERT INTO payment_allocations (tenant_id, payment_id, invoice_id, amount) VALUES (${f.tenantA}, ${pay}, ${inv}, 982.95)`;
    await tx`INSERT INTO bank_transactions (id, tenant_id, bank_account_id, booked_on, amount, label, dedupe_key, payment_id)
      VALUES (${bankTx}, ${f.tenantA}, ${bank}, '2026-10-02', -982.95, 'VIR SALAIRES 09', ${randomUUID()}, ${pay})`;
  });
});

describe("paie", () => {
  it("requalification : versement de paie créé, paiement et rapprochement repris, facture et commande annulées, organisation archivée", async () => {
    await expect(A(f.users.techA, (tx) => tx`SELECT app.invoice_to_payroll(${inv})`)).rejects.toThrow(/Accès refusé|permission/);
    const [{ run }] = await A(f.users.financeA, (tx) => tx`SELECT app.invoice_to_payroll(${inv}) AS run`) as unknown as [{ run: string }];
    const s = await asSystem(async (tx) => ({
      run: (await tx`SELECT reference, period::text AS period, amount::text AS amount, legal_entity_id FROM payroll_runs WHERE id = ${run}`)[0],
      pays: await tx`SELECT id, paid_on::text AS paid_on, amount::text AS amount, reference FROM payroll_payments WHERE run_id = ${run}`,
      bank: (await tx`SELECT payment_id, payroll_payment_id FROM bank_transactions WHERE id = ${bankTx}`)[0],
      inv: (await tx`SELECT status FROM invoices WHERE id = ${inv}`)[0],
      po: (await tx`SELECT status FROM purchase_orders WHERE id = ${po}`)[0],
      org: (await tx`SELECT archived_at FROM organizations WHERE id = ${paie}`)[0],
      oldPay: (await tx`SELECT count(*)::int AS n FROM payments WHERE id = ${pay}`)[0],
    }));
    expect(s.run).toMatchObject({ reference: "BULLETINS-2026-09", period: "2026-09-01", amount: "1685.23", legal_entity_id: f.entityA });
    expect(s.pays).toHaveLength(1);
    expect(s.pays[0]).toMatchObject({ paid_on: "2026-10-02", amount: "982.95", reference: "VIR SALAIRES 09" });
    expect(s.bank).toEqual({ payment_id: null, payroll_payment_id: s.pays[0]!.id });
    expect(s.inv!.status).toBe("annulee");
    expect(s.po!.status).toBe("annulee");
    expect(s.org!.archived_at).not.toBeNull();
    expect(s.oldPay!.n).toBe(0);
    // Déjà annulée : pas de seconde requalification
    await expect(A(f.users.financeA, (tx) => tx`SELECT app.invoice_to_payroll(${inv})`)).rejects.toThrow(/non annulée/);
  });

  it("paie réservée à admin, direction (lecture) et finance ; reste à payer contrôlé ; paiement rapproché figé", async () => {
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM payroll_runs`)).length).toBe(0);
    const [run] = await A(f.users.adminA, (tx) => tx`SELECT id FROM payroll_runs WHERE reference = 'BULLETINS-2026-09'`);
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO payroll_payments (tenant_id, run_id, legal_entity_id, paid_on, amount)
      VALUES (${f.tenantA}, ${run!.id}, ${f.entityA}, '2026-10-15', 800)`)).rejects.toThrow(/reste à payer/);
    await A(f.users.financeA, (tx) => tx`INSERT INTO payroll_payments (tenant_id, run_id, legal_entity_id, paid_on, amount)
      VALUES (${f.tenantA}, ${run!.id}, ${f.entityA}, '2026-10-15', 702.28)`);
    await expect(A(f.users.financeA, (tx) => tx`DELETE FROM payroll_payments WHERE run_id = ${run!.id} AND amount = 982.95`)).rejects.toThrow(/rapproché/);
    await expect(A(f.users.financeA, (tx) => tx`DELETE FROM payroll_runs WHERE id = ${run!.id}`)).rejects.toThrow(/déjà payée/);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO payroll_runs (tenant_id, legal_entity_id, period, reference, currency, amount)
      VALUES (${f.tenantA}, ${f.entityA}, '2026-11-01', 'X', 'EUR', 1)`)).rejects.toThrow(/row-level security/);
  });
});
