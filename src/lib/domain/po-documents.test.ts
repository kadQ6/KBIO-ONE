import { describe, expect, it } from "vitest";
import { docChecks, emptyExtraction, matchLines, orderProposal, parseAmount, parseDay, paymentProposal, receiptProposal, shippingProposal, type PoContext } from "./po-documents";

const ctx: PoContext = {
  currency: "EUR", reference: "PO-2026-014", supplierRef: null, totalTtc: "2016", paid: "0",
  lines: [
    { id: "l1", line_no: 1, reference: "WA03310A", designation: "Câble de lumière 5mm 3m type CF (lot de 5)", quantity: "1", unit_price: "1680", tax_pct: "20", received_qty: "0" },
    { id: "l2", line_no: 2, reference: null, designation: "Optique 30° 4mm HD", quantity: "2", unit_price: "2400", tax_pct: "20", received_qty: "1" },
  ],
};
const line = (o: Partial<{ reference: string | null; designation: string; quantite: string | null; prix_unitaire: string | null; remise_pct: string | null }>) =>
  ({ reference: null, designation: "", quantite: null, unite: null, prix_unitaire: null, remise_pct: null, tva_pct: null, ...o });

describe("pièces du dossier — lecture", () => {
  it("montants aux formats français, anglais et avec devise ; illisible = null", () => {
    expect(parseAmount("1 680,00 €")).toBe("1680");
    expect(parseAmount("1,680.50")).toBe("1680.5");
    expect(parseAmount("1.680,50")).toBe("1680.5");
    expect(parseAmount("12,5")).toBe("12.5");
    expect(parseAmount("1,680")).toBe("1680");
    expect(parseAmount("2.016.000")).toBe("2016000");
    expect(parseAmount("n/a")).toBeNull();
    expect(parseAmount(null)).toBeNull();
  });
  it("dates : ISO, JJ/MM/AAAA, JJ.MM.AA ; dates impossibles refusées", () => {
    expect(parseDay("2026-11-27")).toBe("2026-11-27");
    expect(parseDay("27/11/2026")).toBe("2026-11-27");
    expect(parseDay("03.12.26")).toBe("2026-12-03");
    expect(parseDay("31/02/2026")).toBeNull();
    expect(parseDay("bientôt")).toBeNull();
  });
});

describe("pièces du dossier — rapprochement et contrôles", () => {
  it("référence normalisée puis désignation ; écart de prix détecté net de remise ; ligne inconnue non devinée", () => {
    const m = matchLines(ctx.lines, [
      line({ reference: "WA-03310-A", designation: "Light cable", quantite: "1", prix_unitaire: "1 800,00", remise_pct: "10" }),
      line({ designation: "Optique HD 30° 4 mm", quantite: "1", prix_unitaire: "2400" }),
      line({ designation: "Frais de port", quantite: "1", prix_unitaire: "45" }),
    ]);
    expect(m[0]).toMatchObject({ po_line_id: "l1", method: "reference", priceDiff: true, qtyDiff: false }); // 1800 −10 % = 1620 ≠ 1680
    expect(m[1]).toMatchObject({ po_line_id: "l2", method: "designation", qtyDiff: true });
    expect(m[2]).toMatchObject({ po_line_id: null, method: null });
  });
  it("contrôles : devise différente, total dépassé, ligne non rapprochée", () => {
    const ex = { ...emptyExtraction("facture"), devise: "USD", montant_ttc: "2 500,00", lignes: [line({ designation: "Inconnu", quantite: "1" })] };
    const keys = docChecks(ex, ctx, matchLines(ctx.lines, ex.lignes)).map((c) => `${c.key}:${c.tone}`);
    expect(keys).toEqual(expect.arrayContaining(["currency:danger", "total:danger", "unmatched:warn"]));
    expect(docChecks(emptyExtraction("transport"), ctx, []).map((c) => c.key)).toEqual(["consistent"]);
  });
  it("bon de livraison : quantité plafonnée au reste à recevoir ; lignes soldées absentes", () => {
    const ex = { ...emptyExtraction("bon_livraison"), date_document: "04/12/2026", lignes: [line({ reference: "WA03310A", designation: "x", quantite: "1" }), line({ designation: "Optique 30° 4mm HD", quantite: "5" })] };
    const r = receiptProposal(ex, matchLines(ctx.lines, ex.lignes), ctx);
    expect(r.received_on).toBe("2026-12-04");
    expect(r.lines).toEqual([{ po_line_id: "l1", quantity: "1", max: "1" }, { po_line_id: "l2", quantity: "1", max: "1" }]);
  });
  it("transport : LTA, poids, colis ; paiement : montant lu sinon reste à payer", () => {
    const ex = { ...emptyExtraction("transport"), numero: "176-12345675", transport: { mode: "aerien" as const, transitaire: "Bolloré", numero_lta_bl: null, date_expedition: "2026-12-01",
      date_arrivee_prevue: "2026-12-05", date_arrivee: null, statut_douane: "en_douane" as const, nombre_colis: null, poids_brut_kg: "12,5", poids_taxable_kg: "18", volume_m3: null,
      colis: [{ numero: "1/2", dimensions_cm: "60x40x30", poids_kg: "7", contenu: "Câbles" }, { numero: "2/2", dimensions_cm: "40x30x20", poids_kg: "5,5", contenu: null }] } };
    expect(shippingProposal(ex)).toMatchObject({ shipping_mode: "aerien", tracking_ref: "176-12345675", package_count: "2", gross_weight_kg: "12.5", chargeable_weight_kg: "18" });
    expect(paymentProposal(emptyExtraction("preuve_paiement"), { ...ctx, paid: "1000" }).amount).toBe("1016.00");
  });
  it("devis / BC : prix net de remise, référence fournisseur", () => {
    const o = orderProposal({ ...emptyExtraction("bon_commande"), numero: "AB-778", lignes: [line({ designation: "Câble", quantite: "5", prix_unitaire: "100", remise_pct: "15" })] });
    expect(o).toMatchObject({ supplier_ref: "AB-778", lines: [{ quantity: "5", unit_price: "85" }] });
  });
});
