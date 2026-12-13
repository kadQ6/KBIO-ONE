import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

/** Audit 2026-12 — parc : réception effective (6), pas de recréation après archivage (7), devise de la valeur d'acquisition (8). Migration 0051. */
let f: Fixture;
let project: string, pl: string, other: string, r1: string, r2: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); pl = randomUUID(); other = randomUUID(); r1 = randomUUID(); r2 = randomUUID();
  const po = randomUUID(), sup = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${sup}, ${f.tenantA}, '[FICTIF] Fournisseur parc', '{fournisseur}')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"PRC-" + randomUUID().slice(0, 6).toUpperCase()}, '[FICTIF] Parc', ${f.entityA}, 'vente', 'EUR')`;
  });
  await A(f.users.financeA, async (tx) => {
    await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${po}, ${f.tenantA}, ${project}, ${sup}, ${"PO-PRC-" + randomUUID().slice(0, 6)}, 'EUR')`;
    await tx`INSERT INTO po_lines (id, tenant_id, po_id, line_no, designation, quantity, unit_price) VALUES (${pl}, ${f.tenantA}, ${po}, 1, '[FICTIF] Moniteur', 3, 1000)`;
    await tx`INSERT INTO po_lines (id, tenant_id, po_id, line_no, designation, quantity, unit_price) VALUES (${other}, ${f.tenantA}, ${po}, 2, '[FICTIF] Autre', 1, 10)`;
  });
  await A(f.users.adminA, async (tx) => {
    await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`;
    await tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = '2026-09-01' WHERE id = ${po}`;
    await tx`INSERT INTO receipts (id, tenant_id, po_line_id, received_on, quantity) VALUES (${r1}, ${f.tenantA}, ${pl}, '2026-09-30', 1)`;
    await tx`INSERT INTO receipts (id, tenant_id, po_line_id, received_on, quantity) VALUES (${r2}, ${f.tenantA}, ${pl}, '2026-10-15', 2)`;
  });
});

const addEq = (receipt: string | null, extra: Record<string, unknown> = {}) => A(f.users.adminA, (tx) =>
  tx`INSERT INTO equipment ${tx({ tenant_id: f.tenantA, designation: "[FICTIF] Moniteur", project_id: project, status: "en_stock", po_line_id: pl, receipt_id: receipt, ...extra })} RETURNING id`);

describe("audit 2026-12 : parc et achats", () => {
  it("(6) chaque équipement est rattaché à sa réception, plafonnée à la quantité reçue ; réception protégée", async () => {
    const [e1] = await addEq(r1);
    // 2e unité sur la 1re réception (quantité 1) : refusée
    await expect(addEq(r1)).rejects.toThrow(/plus d'équipements que d'unités reçues sur la réception/);
    await addEq(r2); await addEq(r2);
    // Réception d'une autre ligne : refusée
    await A(f.users.adminA, (tx) => tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${f.tenantA}, ${other}, '2026-10-15', 1)`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO equipment (tenant_id, designation, project_id, status, po_line_id, receipt_id)
      VALUES (${f.tenantA}, 'x', ${project}, 'en_stock', ${other}, ${r1})`)).rejects.toThrow(/n'appartient pas à la ligne de commande/);
    // Réception ramenée sous le nombre d'équipements rattachés, ou supprimée : refusé
    await expect(A(f.users.adminA, (tx) => tx`UPDATE receipts SET quantity = 1 WHERE id = ${r2}`)).rejects.toThrow(/équipement\(s\) au parc rattaché\(s\)/);
    await expect(A(f.users.adminA, (tx) => tx`DELETE FROM receipts WHERE id = ${r1}`)).rejects.toThrow(/equipment_receipt_fk/);
    // La date de réception reste lisible depuis l'équipement
    const [row] = await asSystem((tx) => tx`SELECT r.received_on::text AS d FROM equipment e JOIN receipts r ON r.id = e.receipt_id WHERE e.id = ${e1!.id}`);
    expect(row!.d).toBe("2026-09-30");
  });

  it("(9) l'archivage ne libère pas l'unité reçue : pas de nouvelle entrée au parc à sa place ; réactivation sans nouvelle place (0056)", async () => {
    const [e] = await asSystem((tx) => tx`SELECT id FROM equipment WHERE receipt_id = ${r1}`);
    await A(f.users.adminA, (tx) => tx`UPDATE equipment SET archived_at = now() WHERE id = ${e!.id}`);
    await expect(addEq(r1)).rejects.toThrow(/unités reçues sur la (ligne de commande|réception) \(archivés compris\)/);
    await expect(addEq(null)).rejects.toThrow(/unités reçues sur la ligne de commande \(archivés compris\)/);
    // Une unité déjà archivée ne peut pas non plus être insérée au-delà du plafond
    await expect(addEq(r1, { archived_at: new Date() })).rejects.toThrow(/archivés compris/);
    // La réception ne descend pas sous ses équipements archivés
    await expect(A(f.users.adminA, (tx) => tx`UPDATE receipts SET quantity = 0 WHERE id = ${r1}`)).rejects.toThrow(/archivés compris/);
    await A(f.users.adminA, (tx) => tx`UPDATE equipment SET archived_at = NULL WHERE id = ${e!.id}`);
  });

  it("(7) un équipement archivé n'est pas recréé : même fabricant + modèle + n° de série refusé, réactivation possible", async () => {
    const id = randomUUID();
    const base = { tenant_id: f.tenantA, designation: "[FICTIF] Pousse-seringue", manufacturer: "Marque", model: "PS-1", serial_number: "SN-ARCH-1", status: "en_service" };
    await A(f.users.adminA, (tx) => tx`INSERT INTO equipment ${tx({ id, ...base })}`);
    await A(f.users.adminA, (tx) => tx`UPDATE equipment SET archived_at = now() WHERE id = ${id}`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO equipment ${tx({ ...base, serial_number: "SN-ARCH-1", model: "ps-1" })}`)).rejects.toThrow(/Équipement archivé existant/);
    // Un autre n° de série reste accepté ; la réactivation de l'archivé fonctionne
    await A(f.users.adminA, (tx) => tx`INSERT INTO equipment ${tx({ ...base, serial_number: "SN-ARCH-2" })}`);
    await A(f.users.adminA, (tx) => tx`UPDATE equipment SET archived_at = NULL WHERE id = ${id}`);
  });

  it("(8) la valeur d'acquisition porte sa devise (projet par défaut) et sa base ; sans projet, devise exigée", async () => {
    const [e] = await A(f.users.adminA, (tx) => tx`INSERT INTO equipment (tenant_id, designation, project_id, status, acquisition_value)
      VALUES (${f.tenantA}, '[FICTIF] Défibrillateur', ${project}, 'en_service', 1200) RETURNING acquisition_currency, acquisition_basis`);
    expect(e).toMatchObject({ acquisition_currency: "EUR", acquisition_basis: "manuel" });
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO equipment (tenant_id, designation, status, acquisition_value)
      VALUES (${f.tenantA}, '[FICTIF] Sans projet', 'en_service', 100)`)).rejects.toThrow(/devise requise/);
    const [u] = await A(f.users.adminA, (tx) => tx`INSERT INTO equipment (tenant_id, designation, status, acquisition_value, acquisition_currency, acquisition_basis)
      VALUES (${f.tenantA}, '[FICTIF] DJF', 'en_service', 100000, 'DJF', 'cout_complet') RETURNING acquisition_currency, acquisition_basis`);
    expect(u).toMatchObject({ acquisition_currency: "DJF", acquisition_basis: "cout_complet" });
    // Valeur effacée : devise et base effacées
    const [c] = await A(f.users.adminA, (tx) => tx`UPDATE equipment SET acquisition_value = NULL WHERE designation = '[FICTIF] DJF' RETURNING acquisition_currency, acquisition_basis`);
    expect(c).toMatchObject({ acquisition_currency: null, acquisition_basis: null });
  });
});
