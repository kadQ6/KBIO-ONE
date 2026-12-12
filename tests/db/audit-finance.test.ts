import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => { throw new Error("hors requête"); } }));
const { loadFinance, loadMonthly } = await import("../../src/lib/queries/finance");

let f: Fixture;
let project: string, supplier: string, po: string, inv: string, director: string;
beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); supplier = randomUUID(); po = randomUUID(); inv = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${supplier}, ${f.tenantA}, 'Fournisseur audit', '{fournisseur}')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
             VALUES (${project}, ${f.tenantA}, ${"KFR-2026-" + Math.floor(Math.random() * 900 + 100)}, 'Projet audit', ${f.entityA}, 'vente', 'EUR')`;
    // Commande SANS date de commande (cas réel : 45 commandes en base) : l'engagé mensuel doit la compter quand même
    await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency, fx_rate)
             VALUES (${po}, ${f.tenantA}, ${project}, ${supplier}, ${"PO-" + randomUUID().slice(0, 8)}, 'EUR', 1)`;
    await tx`INSERT INTO po_lines (tenant_id, po_id, line_no, designation, quantity, unit_price, tax_pct) VALUES (${f.tenantA}, ${po}, 1, 'Moniteur', 10, 100, 20)`;
    const [d] = await tx`INSERT INTO users (email, full_name) VALUES (${`dir-${randomUUID()}@exemple.test`}, 'dir') RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${d!.id}, 'direction')`;
    director = String(d!.id);
  });
  await asUser(director, f.tenantA, (tx) => tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`);
  await asSystem(async (tx) => {
    await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, po_id, number, issue_date, currency, amount_ht, tax_amount, fx_rate, status)
             VALUES (${inv}, ${f.tenantA}, ${project}, 'fournisseur', ${supplier}, ${po}, ${"F-" + randomUUID().slice(0, 6)}, '2026-06-12', 'EUR', 400, 80, 1, 'validee')`;
    // Facture hors commande
    await tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht, tax_amount, fx_rate, status)
             VALUES (${f.tenantA}, ${project}, 'fournisseur', ${supplier}, ${"H-" + randomUUID().slice(0, 6)}, '2026-07-02', 'EUR', 50, 10, 1, 'validee')`;
  });
});
afterAll(async () => { await sql.end(); });

describe("audit calculs : intégrité garantie par la base", () => {
  it("avoir : hérite de la commande de la facture d'origine ; cumul plafonné à la facture (HT et TVA)", async () => {
    const av = randomUUID();
    await asSystem((tx) => tx`INSERT INTO invoices (id, tenant_id, project_id, direction, kind, credited_invoice_id, org_id, number, issue_date, currency, amount_ht, tax_amount, fx_rate, status)
      VALUES (${av}, ${f.tenantA}, ${project}, 'fournisseur', 'avoir', ${inv}, ${supplier}, ${"AV-" + randomUUID().slice(0, 6)}, '2026-06-20', 'EUR', 100, 20, 1, 'validee')`);
    const [a] = await asSystem((tx) => tx`SELECT po_id FROM invoices WHERE id = ${av}`);
    expect(a!.po_id).toBe(po);
    await expect(asSystem((tx) => tx`INSERT INTO invoices (tenant_id, project_id, direction, kind, credited_invoice_id, org_id, number, issue_date, currency, amount_ht, tax_amount, fx_rate, status)
      VALUES (${f.tenantA}, ${project}, 'fournisseur', 'avoir', ${inv}, ${supplier}, ${"AV-" + randomUUID().slice(0, 6)}, '2026-06-21', 'EUR', 301, 0, 1, 'validee')`)).rejects.toThrow(/Avoir supérieur/);
  });

  it("TVA récupérable : l'avoir fournisseur vient en déduction (montant négatif)", async () => {
    const rows = await asSystem((tx) => tx`SELECT doc_kind, tax_amount::text AS tax FROM vat_items WHERE project_id = ${project} ORDER BY tax_amount`);
    expect(rows.map((r) => [r.doc_kind, r.tax])).toEqual([["avoir", "-20.00"], ["facture", "10.00"], ["facture", "80.00"]]);
    // Suivi possible sur l'avoir (déclaré avec la période)
    const [av] = await asSystem((tx) => tx`SELECT id FROM vat_items WHERE project_id = ${project} AND doc_kind = 'avoir'`);
    await asSystem((tx) => tx`INSERT INTO vat_recoveries (tenant_id, invoice_id, status, declared_period) VALUES (${f.tenantA}, ${av!.id}, 'declaree', '2026-06')`);
  });

  it("devise du projet verrouillée dès qu'une pièce financière existe", async () => {
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => tx`UPDATE projects SET currency = 'DJF' WHERE id = ${project}`)).rejects.toThrow(/Devise du projet verrouillée/);
    const empty = randomUUID();
    await asSystem((tx) => tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${empty}, ${f.tenantA}, ${"KFR-2026-" + Math.floor(Math.random() * 900 + 100)}, 'Projet vide', ${f.entityA}, 'vente', 'EUR')`);
    await asSystem((tx) => tx`UPDATE projects SET currency = 'DJF' WHERE id = ${empty}`);
  });

  it("engagé : la ventilation mensuelle totalise exactement l'engagé de la synthèse (commande sans date incluse)", async () => {
    const fin = (await asSystem((tx) => loadFinance(tx, [project]))).get(project)!;
    const months = await asSystem((tx) => loadMonthly(tx, project));
    const sum = months.reduce((s, m) => s + Number(m.committed), 0);
    // max(1 000 commandés, 300 facturés nets) + 50 hors commande
    expect(fin.committed.toString()).toBe("1050");
    expect(sum).toBe(1050);
    // Commande TTC non facturée : 1 200 − (480 − 120) = 840
    expect(fin.uninvoicedTtc.toString()).toBe("840");
  });
});
