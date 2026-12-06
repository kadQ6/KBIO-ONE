import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let project: string, supplier: string, po: string, pl: string, otherPl: string, inv: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
const head = async () => (await asSystem((tx) => tx`SELECT amount_ht::text AS ht, tax_amount::text AS tva, amount_ttc::text AS ttc FROM invoices WHERE id = ${inv}`))[0]!;
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); supplier = randomUUID(); po = randomUUID(); pl = randomUUID(); otherPl = randomUUID(); inv = randomUUID();
  const po2 = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${supplier}, ${f.tenantA}, 'Fournisseur [FICTIF]', '{fournisseur}')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"IL-" + randomUUID().slice(0, 6).toUpperCase()}, 'Factures en lignes', ${f.entityA}, 'vente', 'EUR')`;
  });
  await A(f.users.financeA, async (tx) => {
    for (const [id, lid, ref] of [[po, pl, "A"], [po2, otherPl, "B"]] as const) {
      await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${id}, ${f.tenantA}, ${project}, ${supplier}, ${"PO-" + ref + randomUUID().slice(0, 6)}, 'EUR')`;
      await tx`INSERT INTO po_lines (id, tenant_id, po_id, line_no, designation, quantity, unit_price, tax_pct) VALUES (${lid}, ${f.tenantA}, ${id}, 1, 'Pousse-seringue', 10, 250, 20)`;
    }
  });
  await A(f.users.adminA, async (tx) => {
    await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`;
    await tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = '2026-06-01' WHERE id = ${po}`;
  });
  await A(f.users.adminA, (tx) => tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${f.tenantA}, ${pl}, '2026-06-10', 6)`);
});

describe("factures détaillées en lignes", () => {
  it("montants de ligne calculés (remise, TVA) ; en-tête = somme des lignes, y compris contre une saisie manuelle", async () => {
    await A(f.users.financeA, (tx) => tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, po_id, number, issue_date, currency, amount_ht, tax_amount)
      VALUES (${inv}, ${f.tenantA}, ${project}, 'fournisseur', ${supplier}, ${po}, ${"F-" + randomUUID().slice(0, 6)}, '2026-06-15', 'EUR', 999, 0)`);
    await A(f.users.financeA, (tx) => tx`INSERT INTO invoice_lines (tenant_id, invoice_id, description, quantity, unit_price, discount_pct, tax_pct, po_line_id)
      VALUES (${f.tenantA}, ${inv}, 'Pousse-seringue', 6, 250, 10, 20, ${pl}), (${f.tenantA}, ${inv}, 'Transport', 1, 80.555, 0, 20, null)`);
    // 6 × 250 × 0,9 = 1350 ; TVA 270 ; transport 80,56 (arrondi) ; TVA 16,11
    expect(await head()).toEqual({ ht: "1430.56", tva: "286.11", ttc: "1716.67" });
    await A(f.users.financeA, (tx) => tx`UPDATE invoices SET amount_ht = 1, notes = 'x' WHERE id = ${inv}`);
    expect((await head()).ht).toBe("1430.56");
    await A(f.users.financeA, (tx) => tx`DELETE FROM invoice_lines WHERE invoice_id = ${inv} AND description = 'Transport'`);
    expect(await head()).toEqual({ ht: "1350.00", tva: "270.00", ttc: "1620.00" });
  });

  it("ligne de commande d'une autre commande refusée ; chef de projet en lecture seule ; technicien : rien", async () => {
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO invoice_lines (tenant_id, invoice_id, description, quantity, unit_price, po_line_id)
      VALUES (${f.tenantA}, ${inv}, 'x', 1, 1, ${otherPl})`)).rejects.toThrow(/hors de la commande/);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM invoice_lines`)).length).toBe(0);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO invoice_lines (tenant_id, invoice_id, description, quantity, unit_price) VALUES (${f.tenantA}, ${inv}, 'x', 1, 1)`))
      .rejects.toThrow(/row-level security/);
  });

  it("facture validée : lignes figées, en-tête inchangé", async () => {
    await A(f.users.financeA, (tx) => tx`UPDATE invoices SET status = 'validee' WHERE id = ${inv}`);
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO invoice_lines (tenant_id, invoice_id, description, quantity, unit_price) VALUES (${f.tenantA}, ${inv}, 'x', 1, 1)`))
      .rejects.toThrow(/immuable/);
    await expect(A(f.users.financeA, (tx) => tx`UPDATE invoice_lines SET quantity = 1 WHERE invoice_id = ${inv}`)).rejects.toThrow(/immuable/);
    await expect(A(f.users.financeA, (tx) => tx`DELETE FROM invoice_lines WHERE invoice_id = ${inv}`)).rejects.toThrow(/immuable/);
    expect((await head()).ht).toBe("1350.00");
  });
});
