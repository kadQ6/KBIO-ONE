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

  it("audit 2026-12 : rattrapage 0048 des avoirs validés réellement appliqué, échecs journalisés (0053)", async () => {
    // Données antérieures à 0048 : avoirs validés sans commande (garde d'héritage désactivée le temps de les créer)
    const legacy = async (date: string) => {
      const id = randomUUID();
      await sql.begin(async (tx) => {
        await tx`ALTER TABLE invoices DISABLE TRIGGER trg_credit_note_guard`;
        await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, kind, credited_invoice_id, org_id, number, issue_date, currency, amount_ht, tax_amount, fx_rate, status)
          VALUES (${id}, ${f.tenantA}, ${project}, 'fournisseur', 'avoir', ${inv}, ${supplier}, ${"AVL-" + randomUUID().slice(0, 6)}, ${date}, 'EUR', 10, 0, 1, 'validee')`;
        await tx`ALTER TABLE invoices ENABLE TRIGGER trg_credit_note_guard`;
      });
      return id;
    };
    const ok = await legacy("2026-06-22"), closed = await legacy("2026-05-15");
    await asSystem((tx) => tx`INSERT INTO period_closures (tenant_id, legal_entity_id, month) VALUES (${f.tenantA}, ${f.entityA}, '2026-05-01')`);
    // Seule modification permise sur un avoir validé : la commande de la facture d'origine
    await expect(asSystem((tx) => tx`UPDATE invoices SET po_id = ${po}, amount_ht = 9 WHERE id = ${ok}`)).rejects.toThrow(/immuable/);
    const [res] = await sql`SELECT linked, failed FROM app.backfill_credit_note_po()`;
    expect(res).toMatchObject({ linked: 1, failed: 1 });
    const rows = await asSystem((tx) => tx`SELECT id, po_id FROM invoices WHERE id IN (${ok}, ${closed})`);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.po_id]))).toEqual({ [ok]: po, [closed]: null });
    // Échec tracé avec son motif, visible de l'administration et de la finance, pas d'un technicien
    const [issue] = await asUser(f.users.financeA, f.tenantA, (tx) => tx`SELECT detail, resolved_at FROM migration_issues WHERE object_id = ${closed}`);
    expect(issue!.detail).toMatch(/Période clôturée \(2026-05\)/);
    expect(issue!.resolved_at).toBeNull();
    expect(await asUser(f.users.techA, f.tenantA, (tx) => tx`SELECT 1 FROM migration_issues`)).toHaveLength(0);
    // Après réouverture de la période, la reprise rejouée rattache l'avoir et clôt l'anomalie
    await asSystem((tx) => tx`DELETE FROM period_closures WHERE legal_entity_id = ${f.entityA} AND month = '2026-05-01'`);
    const [again] = await sql`SELECT linked, failed FROM app.backfill_credit_note_po()`;
    expect(again).toMatchObject({ linked: 1, failed: 0 });
    const [done] = await asSystem((tx) => tx`SELECT resolved_at FROM migration_issues WHERE object_id = ${closed}`);
    expect(done!.resolved_at).not.toBeNull();
    // Nettoyage : ces avoirs de test ne doivent pas fausser les contrôles TVA suivants
    await sql.begin(async (tx) => {
      await tx`ALTER TABLE invoices DISABLE TRIGGER USER`;
      await tx`DELETE FROM migration_issues WHERE object_id IN (${ok}, ${closed})`;
      await tx`DELETE FROM invoices WHERE id IN (${ok}, ${closed})`;
      await tx`ALTER TABLE invoices ENABLE TRIGGER USER`;
    });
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

  it("audit 2026-12 : devise du projet verrouillée par toute dépendance monétaire (GMAO, stock, parc), dépendances nommées (0054)", async () => {
    const mk = async () => {
      const id = randomUUID();
      await asSystem((tx) => tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
        VALUES (${id}, ${f.tenantA}, ${"KFR-2026-" + Math.floor(Math.random() * 9000 + 1000)}, '[FICTIF] Devise', ${f.entityA}, 'vente', 'EUR')`);
      return id;
    };
    const change = (id: string) => asUser(f.users.adminA, f.tenantA, (tx) => tx`UPDATE projects SET currency = 'DJF' WHERE id = ${id}`);
    const cases: [string, (p: string) => Promise<unknown>][] = [
      ["coûts de maintenance", (p) => asSystem((tx) => tx`INSERT INTO maintenance_costs (tenant_id, project_id, incurred_on, category, label, amount) VALUES (${f.tenantA}, ${p}, '2026-06-01', 'pieces', 'Pièce', 10)`)],
      ["budget GMAO", (p) => asSystem((tx) => tx`INSERT INTO gmao_budget_lines (tenant_id, project_id, year, category, amount) VALUES (${f.tenantA}, ${p}, 2026, 'pieces', 100)`)],
      ["taux horaires GMAO", (p) => asSystem((tx) => tx`INSERT INTO gmao_settings (tenant_id, project_id, hourly_rate) VALUES (${f.tenantA}, ${p}, 45)`)],
      ["valeurs d'acquisition du parc", (p) => asSystem((tx) => tx`INSERT INTO equipment (tenant_id, designation, project_id, status, acquisition_value) VALUES (${f.tenantA}, '[FICTIF] Parc', ${p}, 'en_service', 500)`)],
    ];
    for (const [label, add] of cases) {
      const p = await mk();
      await add(p);
      await expect(change(p), label).rejects.toThrow(new RegExp(`Devise du projet verrouillée.*${label}`));
    }
    // Valeur d'acquisition dans une autre devise : ne dépend pas de la devise du projet
    const p = await mk();
    await asSystem((tx) => tx`INSERT INTO equipment (tenant_id, designation, project_id, status, acquisition_value, acquisition_currency) VALUES (${f.tenantA}, '[FICTIF] USD', ${p}, 'en_service', 500, 'USD')`);
    await change(p);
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
