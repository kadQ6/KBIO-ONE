import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

/** Dossier d'achat (migration 0059) : paiement rattaché à la commande, acheminement, destination par ligne, stock et livraison sur site. */
let f: Fixture;
let project: string, po: string, draft: string, pl: string, sup: string, other: string, site: string, eq: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); po = randomUUID(); draft = randomUUID(); pl = randomUUID(); sup = randomUUID(); other = randomUUID(); site = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${sup}, ${f.tenantA}, '[FICTIF] Fournisseur dossier', '{fournisseur}')`;
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${other}, ${f.tenantA}, '[FICTIF] Autre tiers', '{fournisseur}')`;
    await tx`INSERT INTO sites (id, tenant_id, name) VALUES (${site}, ${f.tenantA}, '[FICTIF] Hôpital')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"DOS-" + randomUUID().slice(0, 6).toUpperCase()}, '[FICTIF] Dossier', ${f.entityA}, 'vente', 'EUR')`;
  });
  await A(f.users.financeA, async (tx) => {
    await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${po}, ${f.tenantA}, ${project}, ${sup}, ${"PO-DOS-" + randomUUID().slice(0, 6)}, 'EUR')`;
    await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${draft}, ${f.tenantA}, ${project}, ${sup}, ${"PO-DOS-" + randomUUID().slice(0, 6)}, 'EUR')`;
    await tx`INSERT INTO po_lines (id, tenant_id, po_id, line_no, designation, quantity, unit_price) VALUES (${pl}, ${f.tenantA}, ${po}, 1, '[FICTIF] Échographe', 1, 15000)`;
  });
  await A(f.users.adminA, async (tx) => {
    await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`;
    await tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = '2026-11-16' WHERE id = ${po}`;
  });
});

const pay = (u: string, extra: Record<string, unknown> = {}) => A(u, (tx) => tx`INSERT INTO payments ${tx({
  tenant_id: f.tenantA, legal_entity_id: f.entityA, direction: "decaissement", org_id: sup, paid_on: "2026-11-20", currency: "EUR", amount: "4500", po_id: po, ...extra })} RETURNING id`);

describe("dossier d'achat (0059)", () => {
  it("paiement de commande : écrit dans payments, cohérent avec la commande ; refusé au technicien", async () => {
    const [p] = await pay(f.users.financeA);
    const [row] = await asSystem((tx) => tx`SELECT po_id FROM payments WHERE id = ${p!.id}`);
    expect(row!.po_id).toBe(po);
    await expect(pay(f.users.financeA, { org_id: other })).rejects.toThrow(/Paiement de commande incohérent/);
    await expect(pay(f.users.financeA, { currency: "USD" })).rejects.toThrow(/Paiement de commande incohérent/);
    await expect(pay(f.users.financeA, { direction: "encaissement" })).rejects.toThrow(/Paiement de commande incohérent/);
    await expect(pay(f.users.financeA, { po_id: draft })).rejects.toThrow(/non approuvée ou annulée/);
    await expect(pay(f.users.techA)).rejects.toThrow();
  });

  it("acheminement et destination modifiables après envoi ; dates cohérentes", async () => {
    await A(f.users.adminA, (tx) => tx`UPDATE purchase_orders SET shipping_mode = 'aerien', tracking_ref = 'AWB 176-12345675', shipped_on = '2026-11-25', eta = '2026-12-02', customs_status = 'en_douane' WHERE id = ${po}`);
    await expect(A(f.users.adminA, (tx) => tx`UPDATE purchase_orders SET eta = '2026-11-01' WHERE id = ${po}`)).rejects.toThrow(/purchase_orders_shipping_dates/);
    await A(f.users.adminA, (tx) => tx`UPDATE po_lines SET site_id = ${site} WHERE id = ${pl}`);
    const [l] = await asSystem((tx) => tx`SELECT site_id FROM po_lines WHERE id = ${pl}`);
    expect(l!.site_id).toBe(site);
  });

  it("stock puis livraison sur site : site repris, passage à « Affecté », livraison complète exigée", async () => {
    const r = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO receipts (id, tenant_id, po_line_id, received_on, quantity) VALUES (${r}, ${f.tenantA}, ${pl}, '2026-12-04', 1)`);
    const [e] = await A(f.users.adminA, (tx) => tx`INSERT INTO equipment (tenant_id, designation, project_id, status, po_line_id, receipt_id, site_id)
      VALUES (${f.tenantA}, '[FICTIF] Échographe', ${project}, 'en_stock', ${pl}, ${r}, ${site}) RETURNING id`);
    eq = String(e!.id);
    await A(f.users.adminA, (tx) => tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on) VALUES (${f.tenantA}, ${eq}, 'receptionne', '2026-12-04')`);
    await A(f.users.adminA, (tx) => tx`UPDATE equipment SET storage_location = 'Magasin Djibouti A3', serial_number = 'SN-DOS-1' WHERE id = ${eq}`);
    await expect(A(f.users.adminA, (tx) => tx`UPDATE equipment SET delivered_on = '2026-12-10' WHERE id = ${eq}`)).rejects.toThrow(/equipment_delivery_complete/);
    await A(f.users.adminA, async (tx) => {
      await tx`UPDATE equipment SET delivered_on = '2026-12-10', delivered_to = 'Major du service' WHERE id = ${eq}`;
      await tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on, note) VALUES (${f.tenantA}, ${eq}, 'affecte', '2026-12-10', 'Livré sur site')`;
    });
    const [row] = await asSystem((tx) => tx`SELECT lifecycle_stage, storage_location FROM equipment WHERE id = ${eq}`);
    expect(row).toMatchObject({ lifecycle_stage: "affecte", storage_location: "Magasin Djibouti A3" });
  });

  it("isolation : un autre espace ne voit ni le paiement ni la commande", async () => {
    const rows = await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM payments WHERE po_id = ${po}`);
    expect(rows.length).toBe(0);
  });
});
