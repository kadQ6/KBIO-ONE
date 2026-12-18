import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { startFakeAnthropic, type FakeAnthropic } from "../fake-anthropic";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

/** Pièces du dossier d'achat (migration 0060) : dépôt, lecture IA (faux serveur), application à la table de référence, droits. */
vi.mock("server-only", () => ({}));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "kbio-podoc-"));
const fake: FakeAnthropic = await startFakeAnthropic();
process.env.ANTHROPIC_BASE_URL = fake.url;
process.env.ANTHROPIC_API_KEY = "cle-de-test-factice";
const svc = await import("../../src/lib/purchases/po-documents");
const extract = await import("../../src/lib/ai/po-extract");
const dom = await import("../../src/lib/domain/po-documents");

let f: Fixture;
let project: string, sup: string, po: string, l1: string, l2: string, draftPo: string, cdp: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
const U = (u: string) => ({ tenantId: f.tenantA, userId: u });
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag} ${randomUUID()}\n`);
const add = (u: string, type: string, poId = po, buf = pdf(type)) => A(u, (tx) => svc.addPoDocument(tx, U(u), poId, buf, `${type}.pdf`, type as never));
const apply = (u: string, id: string, payload: unknown) => A(u, (tx) => svc.applyPoDocument(tx, U(u), id, payload));
afterAll(async () => { await fake.close(); await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); sup = randomUUID(); po = randomUUID(); l1 = randomUUID(); l2 = randomUUID(); draftPo = randomUUID();
  cdp = await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${sup}, ${f.tenantA}, '[FICTIF] Olympus test', '{fournisseur}')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"PDC-" + randomUUID().slice(0, 6).toUpperCase()}, '[FICTIF] Pièces', ${f.entityA}, 'vente', 'EUR')`;
    const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`cdp-${randomUUID()}@exemple.test`}, 'cdp') RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, 'chef_projet')`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id) VALUES (${f.tenantA}, ${project}, ${u!.id})`;
    await tx`INSERT INTO ai_settings (tenant_id, data_consent) VALUES (${f.tenantA}, true)`;
    await tx`UPDATE ai_settings SET enabled = true WHERE tenant_id = ${f.tenantA}`;
    return String(u!.id);
  });
  await A(f.users.financeA, async (tx) => {
    await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${po}, ${f.tenantA}, ${project}, ${sup}, ${"PO-PDC-" + randomUUID().slice(0, 6)}, 'EUR')`;
    await tx`INSERT INTO po_lines (id, tenant_id, po_id, line_no, reference, designation, quantity, unit_price, tax_pct) VALUES
      (${l1}, ${f.tenantA}, ${po}, 1, 'WA03310A', '[FICTIF] Câble de lumière 5mm 3m', 2, 1680, 20),
      (${l2}, ${f.tenantA}, ${po}, 2, NULL, '[FICTIF] Optique 30° 4mm HD', 1, 2400, 20)`;
    await tx`INSERT INTO purchase_orders (id, tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${draftPo}, ${f.tenantA}, ${project}, ${sup}, ${"PO-PDC-D" + randomUUID().slice(0, 6)}, 'EUR')`;
    await tx`INSERT INTO po_lines (tenant_id, po_id, line_no, designation, quantity, unit_price) VALUES (${f.tenantA}, ${draftPo}, 1, 'Provisoire', 1, 1)`;
  });
  await A(f.users.adminA, async (tx) => {
    await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po}`;
    await tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = '2026-11-27' WHERE id = ${po}`;
  });
});

const invoiceRead = {
  ...dom.emptyExtraction("facture"), numero: "FA-2026-7781", date_document: "03/12/2026", date_echeance: "2027-01-02", devise: "EUR",
  montant_ht: "5 760,00", montant_tva: "1 152,00", montant_ttc: "6 912,00",
  lignes: [
    { reference: "WA-03310-A", designation: "Light cable 5mm 3m", quantite: "2", unite: "pce", prix_unitaire: "1 680,00", remise_pct: null, tva_pct: "20" },
    { reference: null, designation: "Optique HD 30° 4 mm", quantite: "1", unite: null, prix_unitaire: "2400", remise_pct: null, tva_pct: "20" },
  ],
};

describe("pièces du dossier d'achat (0060)", () => {
  it("dépôt : même fichier = même pièce ; type de fichier contrôlé ; technicien refusé", async () => {
    const buf = pdf("facture");
    const a = await add(f.users.financeA, "facture", po, buf);
    const b = await add(f.users.financeA, "facture", po, buf);
    expect(b).toEqual({ id: a.id, duplicate: true });
    await expect(A(f.users.financeA, (tx) => svc.addPoDocument(tx, U(f.users.financeA), po, Buffer.from("MZ\x90\x00exe"), "virus.pdf", "facture"))).rejects.toMatchObject({ code: "PODOC_TYPE" });
    await expect(add(f.users.techA, "transport")).rejects.toThrow();
  });

  it("facture : lecture IA → proposition rapprochée ligne à ligne → facture brouillon rattachée, appliquée une seule fois", async () => {
    const { id } = await add(f.users.financeA, "facture");
    fake.queue.push({ content: [{ type: "text", text: JSON.stringify(invoiceRead) }] });
    const r = await extract.extractPoDocument({ userId: f.users.financeA, tenantId: f.tenantA }, id);
    expect(r.ok).toBe(true);
    const body = fake.requests.at(-1)!.body as { messages: { content: { type: string }[] }[] };
    expect(body.messages[0]!.content[0]!.type).toBe("document");
    const [row] = await A(f.users.financeA, (tx) => tx`SELECT extraction FROM po_documents WHERE id = ${id}`);
    const ex = dom.poDocExtractionSchema.parse(row!.extraction);
    const ctx = (await A(f.users.financeA, (tx) => svc.loadPoContext(tx, po)))!;
    const matches = dom.matchLines(ctx.lines, ex.lignes);
    expect(matches.map((m) => m.po_line_id)).toEqual([l1, l2]);
    const prop = dom.invoiceProposal(ex, matches, ctx);
    expect(prop).toMatchObject({ number: "FA-2026-7781", issue_date: "2026-12-03", read_ht: "5760" });
    const out = await apply(f.users.financeA, id, prop);
    expect(out.appliedKind).toBe("invoice");
    const [inv] = await asSystem((tx) => tx`SELECT status, po_id, amount_ht::text, tax_amount::text, document_id, direction FROM invoices WHERE id = ${out.appliedId}`);
    expect(inv).toMatchObject({ status: "brouillon", po_id: po, amount_ht: "5760.00", tax_amount: "1152.00", direction: "fournisseur" });
    const il = await asSystem((tx) => tx`SELECT po_line_id FROM invoice_lines WHERE invoice_id = ${out.appliedId} ORDER BY position`);
    expect(il.map((x) => x.po_line_id)).toEqual([l1, l2]);
    await expect(apply(f.users.financeA, id, prop)).rejects.toMatchObject({ code: "PODOC_DONE" });
    await expect(A(f.users.financeA, (tx) => tx`UPDATE po_documents SET status = 'a_verifier' WHERE id = ${id}`)).rejects.toThrow(/figée/);
  });

  it("preuve de paiement : paiement dans Finances, rattaché à la commande, avec le justificatif", async () => {
    const { id } = await add(f.users.financeA, "preuve_paiement");
    const out = await apply(f.users.financeA, id, { amount: "3456,00", paid_on: "2026-12-05", method: "virement", reference: "VIR 0099" });
    const [p] = await asSystem((tx) => tx`SELECT p.amount::text, p.po_id, p.document_id = d.document_id AS same_doc FROM payments p, po_documents d WHERE p.id = ${out.appliedId} AND d.id = ${id}`);
    expect(p).toMatchObject({ amount: "3456.00", po_id: po, same_doc: true });
  });

  it("transport / colisage : acheminement, poids, colis écrits sur la commande", async () => {
    const { id } = await add(f.users.adminA, "transport");
    await apply(f.users.adminA, id, {
      shipping_mode: "aerien", forwarder: "[FICTIF] Transitaire", tracking_ref: "176-12345675", shipped_on: "2026-12-01", eta: "2026-12-05", customs_status: "en_douane",
      arrived_on: "", package_count: "2", gross_weight_kg: "12,5", chargeable_weight_kg: "18", volume_m3: "",
      packing_list: [{ numero: "1/2", dimensions_cm: "60x40x30", poids_kg: "7", contenu: "Câbles" }, { numero: "2/2", dimensions_cm: "40x30x20", poids_kg: "5.5", contenu: null }],
    });
    const [o] = await asSystem((tx) => tx`SELECT shipping_mode, tracking_ref, package_count, gross_weight_kg::text, jsonb_array_length(packing_list) AS n FROM purchase_orders WHERE id = ${po}`);
    expect(o).toMatchObject({ shipping_mode: "aerien", tracking_ref: "176-12345675", package_count: 2, gross_weight_kg: "12.500", n: 2 });
  });

  it("bon de livraison : réceptions créées, quantités plafonnées par la base", async () => {
    const { id } = await add(f.users.adminA, "bon_livraison");
    await expect(apply(f.users.adminA, id, { received_on: "2026-12-06", delivery_ref: "BL-1", lines: [{ po_line_id: l1, quantity: "3" }] })).rejects.toThrow(/supérieure/);
    await apply(f.users.adminA, id, { received_on: "2026-12-06", delivery_ref: "BL-1", lines: [{ po_line_id: l1, quantity: "2" }, { po_line_id: l2, quantity: "" }] });
    const [o] = await asSystem((tx) => tx`SELECT status FROM purchase_orders WHERE id = ${po}`);
    expect(o!.status).toBe("recue_partielle");
  });

  it("devis sur une demande : lignes remplacées ; commande approuvée : lignes figées", async () => {
    const { id } = await add(f.users.adminA, "devis", draftPo);
    await apply(f.users.adminA, id, { supplier_ref: "Q-445", ordered_on: "", replace_lines: true,
      lines: [{ reference: "A1", designation: "[FICTIF] Colonne", quantity: "1", unit: null, unit_price: "9000", tax_pct: "20" }, { reference: null, designation: "[FICTIF] Moniteur", quantity: "2", unit: null, unit_price: "850.5", tax_pct: "20" }] });
    const lines = await asSystem((tx) => tx`SELECT designation FROM po_lines WHERE po_id = ${draftPo} ORDER BY line_no`);
    expect(lines.map((l) => l.designation)).toEqual(["[FICTIF] Colonne", "[FICTIF] Moniteur"]);
    const b = await add(f.users.adminA, "bon_commande");
    await expect(apply(f.users.adminA, b.id, { supplier_ref: "OC-1", ordered_on: "", replace_lines: true, lines: [{ reference: null, designation: "x", quantity: "1", unit: null, unit_price: "1", tax_pct: "0" }] }))
      .rejects.toMatchObject({ code: "PODOC_LOCKED" });
    await apply(f.users.adminA, b.id, { supplier_ref: "OC-1", ordered_on: "", replace_lines: false, lines: [] });
    const [o] = await asSystem((tx) => tx`SELECT supplier_ref FROM purchase_orders WHERE id = ${po}`);
    expect(o!.supplier_ref).toBe("OC-1");
  });

  it("droits : factures invisibles au chef de projet non responsable ; autre espace ne voit rien", async () => {
    const seen = await A(cdp, (tx) => tx`SELECT doc_type FROM po_documents WHERE po_id = ${po}`);
    expect(seen.map((r) => r.doc_type)).not.toContain("facture");
    expect(await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT 1 FROM po_documents WHERE po_id = ${po}`)).toHaveLength(0);
    expect(await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT 1 FROM documents d JOIN po_documents p ON p.document_id = d.id`)).toHaveLength(0);
  });
});
