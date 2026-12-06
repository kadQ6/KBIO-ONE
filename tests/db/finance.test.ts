import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let cdp: string;
let dir: string;
let project: string;
let supplier: string;
let client: string;
let po: string;
let line: string;

const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);

beforeAll(async () => {
  f = await createFixture();
  cdp = await asSystem(async (tx) => {
    const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`cdp-${randomUUID()}@exemple.test`}, 'cdp') RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, 'chef_projet')`;
    return u!.id as string;
  });
  dir = await asSystem(async (tx) => {
    const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`dir-${randomUUID()}@exemple.test`}, 'dir') RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, 'direction')`;
    return u!.id as string;
  });
  project = randomUUID(); supplier = randomUUID(); client = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${supplier}, ${f.tenantA}, 'Fournisseur', '{fournisseur}'), (${client}, ${f.tenantA}, 'Client', '{client}')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, manager_id)
             VALUES (${project}, ${f.tenantA}, ${"KFR-2026-" + Math.floor(Math.random() * 900 + 100)}, 'Projet finance', ${f.entityA}, 'vente', 'EUR', ${cdp})`;
  });
  po = randomUUID(); line = randomUUID();
});
afterAll(async () => { await sql.end(); });

describe("flux achats", () => {
  it("le chef de projet crée une demande mais ne peut pas l'approuver", async () => {
    await A(cdp, async (tx) => {
      await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency, fx_rate)
               VALUES (${po}, ${f.tenantA}, ${project}, ${supplier}, ${"PO-" + randomUUID().slice(0, 8)}, 'USD', 0.9)`;
      await tx`INSERT INTO po_lines (id, tenant_id, po_id, line_no, designation, quantity, unit_price) VALUES (${line}, ${f.tenantA}, ${po}, 1, 'Moniteur', 10, 100)`;
    });
    await expect(A(cdp, (tx) => tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`)).rejects.toThrow(/Approbation réservée/);
  });

  it("approbation par la direction seulement (seuil 0), lignes figées, réception impossible avant envoi, envoi par la finance", async () => {
    await expect(A(f.users.financeA, (tx) => tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`)).rejects.toThrow(/Approbation réservée/);
    await A(dir, (tx) => tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`);
    await expect(A(cdp, (tx) => tx`UPDATE purchase_orders SET status = 'envoyee' WHERE id = ${po}`)).rejects.toThrow(/Approbation réservée/);
    await expect(A(f.users.financeA, (tx) => tx`UPDATE po_lines SET unit_price = 90 WHERE id = ${line}`)).rejects.toThrow(/lignes figées/);
    await expect(A(cdp, (tx) => tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${f.tenantA}, ${line}, '2026-06-01', 1)`)).rejects.toThrow(/non envoyée/);
    await A(f.users.financeA, (tx) => tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = '2026-06-01' WHERE id = ${po}`);
  });

  it("réception partielle puis contrôle de quantité", async () => {
    await A(cdp, (tx) => tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${f.tenantA}, ${line}, '2026-06-10', 6)`);
    const [o] = await A(cdp, (tx) => tx`SELECT status FROM purchase_orders WHERE id = ${po}`);
    expect(o!.status).toBe("recue_partielle");
    await expect(A(cdp, (tx) => tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${f.tenantA}, ${line}, '2026-06-11', 5)`)).rejects.toThrow(/supérieure/);
    await expect(A(f.users.financeA, (tx) => tx`UPDATE purchase_orders SET status = 'annulee' WHERE id = ${po}`)).rejects.toThrow();
  });

  it("le technicien ne voit ni commandes ni factures", async () => {
    const r = await A(f.users.techA, (tx) => tx`SELECT (SELECT count(*) FROM purchase_orders)::int AS po, (SELECT count(*) FROM invoices)::int AS inv`);
    expect(r[0]).toEqual({ po: 0, inv: 0 });
  });
});

describe("factures et paiements", () => {
  const sInv = randomUUID(), cInv = randomUUID(), pay = randomUUID();

  it("facture fournisseur sur commande, validée puis immuable", async () => {
    await A(f.users.financeA, (tx) => tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, po_id, number, issue_date, due_date, currency, amount_ht, tax_amount, fx_rate, status)
      VALUES (${sInv}, ${f.tenantA}, ${project}, 'fournisseur', ${supplier}, ${po}, 'F-1', '2026-06-12', '2026-07-12', 'USD', 600, 120, 0.9, 'validee')`);
    await expect(A(f.users.financeA, (tx) => tx`UPDATE invoices SET amount_ht = 500 WHERE id = ${sInv}`)).rejects.toThrow(/immuable/);
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht)
      VALUES (${f.tenantA}, ${project}, 'fournisseur', ${supplier}, 'F-1', '2026-06-12', 'USD', 1)`)).rejects.toThrow(/duplicate|unique/i);
  });

  it("le chef de projet responsable lit les finances mais ne peut pas facturer", async () => {
    const r = await A(cdp, (tx) => tx`SELECT count(*)::int AS n FROM invoices WHERE project_id = ${project}`);
    expect(r[0]!.n).toBe(1);
    await expect(A(cdp, (tx) => tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht)
      VALUES (${f.tenantA}, ${project}, 'client', ${client}, 'C-X', '2026-06-12', 'EUR', 1)`)).rejects.toThrow(/row-level security/);
  });

  it("paiement partiel : devise, sens et plafond contrôlés", async () => {
    await A(f.users.financeA, async (tx) => {
      await tx`INSERT INTO payments (id, tenant_id, legal_entity_id, direction, org_id, paid_on, currency, amount)
               VALUES (${pay}, ${f.tenantA}, ${f.entityA}, 'decaissement', ${supplier}, '2026-06-20', 'USD', 300)`;
      await tx`INSERT INTO payment_allocations (tenant_id, payment_id, invoice_id, amount, fx_rate) VALUES (${f.tenantA}, ${pay}, ${sInv}, 300, 0.9)`;
    });
    const over = randomUUID();
    await expect(A(f.users.financeA, async (tx) => {
      await tx`INSERT INTO payments (id, tenant_id, legal_entity_id, direction, org_id, paid_on, currency, amount)
               VALUES (${over}, ${f.tenantA}, ${f.entityA}, 'decaissement', ${supplier}, '2026-06-21', 'USD', 500)`;
      await tx`INSERT INTO payment_allocations (tenant_id, payment_id, invoice_id, amount) VALUES (${f.tenantA}, ${over}, ${sInv}, 500)`;
    })).rejects.toThrow(/reste dû/);
    await expect(A(f.users.financeA, async (tx) => {
      await tx`INSERT INTO payments (id, tenant_id, legal_entity_id, direction, org_id, paid_on, currency, amount)
               VALUES (${over}, ${f.tenantA}, ${f.entityA}, 'decaissement', ${supplier}, '2026-06-21', 'EUR', 10)`;
      await tx`INSERT INTO payment_allocations (tenant_id, payment_id, invoice_id, amount) VALUES (${f.tenantA}, ${over}, ${sInv}, 10)`;
    })).rejects.toThrow(/Devise/);
    await expect(A(f.users.financeA, (tx) => tx`UPDATE invoices SET status = 'annulee' WHERE id = ${sInv}`)).rejects.toThrow(/annulation impossible/);
  });

  it("avoir imputé sur la facture client ; affectation limitée au reste dû", async () => {
    await A(f.users.financeA, async (tx) => {
      await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, number, issue_date, due_date, currency, amount_ht, tax_amount, status)
               VALUES (${cInv}, ${f.tenantA}, ${project}, 'client', ${client}, 'C-1', '2026-06-01', '2026-06-15', 'EUR', 1000, 200, 'validee')`;
      await tx`INSERT INTO invoices (tenant_id, project_id, direction, kind, credited_invoice_id, org_id, number, issue_date, currency, amount_ht, tax_amount, status)
               VALUES (${f.tenantA}, ${project}, 'client', 'avoir', ${cInv}, ${client}, 'AV-1', '2026-06-05', 'EUR', 100, 20, 'validee')`;
    });
    const p2 = randomUUID();
    await expect(A(f.users.financeA, async (tx) => {
      await tx`INSERT INTO payments (id, tenant_id, legal_entity_id, direction, org_id, paid_on, currency, amount)
               VALUES (${p2}, ${f.tenantA}, ${f.entityA}, 'encaissement', ${client}, '2026-06-25', 'EUR', 1200)`;
      await tx`INSERT INTO payment_allocations (tenant_id, payment_id, invoice_id, amount) VALUES (${f.tenantA}, ${p2}, ${cInv}, 1200)`;
    })).rejects.toThrow(/reste dû/);
  });
});

describe("budget et clôture", () => {
  it("budget validé immuable", async () => {
    const b = randomUUID();
    await A(f.users.financeA, async (tx) => {
      await tx`INSERT INTO budgets (id, tenant_id, project_id, revision_no, currency) VALUES (${b}, ${f.tenantA}, ${project}, 0, 'EUR')`;
      await tx`INSERT INTO budget_lines (tenant_id, budget_id, category, label, amount) VALUES (${f.tenantA}, ${b}, 'equipement', 'Moniteurs', 1200)`;
      await tx`UPDATE budgets SET status = 'valide' WHERE id = ${b}`;
    });
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO budget_lines (tenant_id, budget_id, category, label, amount) VALUES (${f.tenantA}, ${b}, 'autre', 'x', 1)`)).rejects.toThrow(/immuable/);
  });

  it("mois clôturé : écriture refusée, clôture non réversible par l'application", async () => {
    await A(f.users.financeA, (tx) => tx`INSERT INTO period_closures (tenant_id, legal_entity_id, month) VALUES (${f.tenantA}, ${f.entityA}, '2026-05-01')`);
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht)
      VALUES (${f.tenantA}, ${project}, 'client', ${client}, 'C-MAI', '2026-05-20', 'EUR', 10)`)).rejects.toThrow(/Période clôturée/);
    await expect(A(f.users.financeA, (tx) => tx`DELETE FROM period_closures WHERE month = '2026-05-01'`)).rejects.toThrow(/permission/);
  });

  it("autre tenant : aucune donnée financière visible", async () => {
    const r = await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT (SELECT count(*) FROM invoices)::int + (SELECT count(*) FROM payments)::int + (SELECT count(*) FROM purchase_orders)::int AS n`);
    expect(r[0]!.n).toBe(0);
  });
});
