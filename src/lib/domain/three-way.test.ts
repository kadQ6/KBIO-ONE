import { describe, expect, it } from "vitest";
import { threeWayMatch, type MatchInvoiceLine, type MatchPoLine } from "./finance";

const po: MatchPoLine[] = [
  { id: "l1", line_no: 1, reference: "MX-450", designation: "Moniteur", quantity: "2", unit_price: "1000", received_qty: "2" },
  { id: "l2", line_no: 2, reference: null, designation: "Câbles", quantity: "10", unit_price: "5", received_qty: "4" },
  { id: "l3", line_no: 3, reference: "PSU-1", designation: "Alimentation", quantity: "1", unit_price: "200", received_qty: "1" },
];
const line = (p: Partial<MatchInvoiceLine>): MatchInvoiceLine => ({ invoice_id: "f1", number: "F-1", kind: "facture", po_line_id: null, reference: null, description: "x", quantity: "1", unit_price: "0", discount_pct: "0", ...p });

describe("threeWayMatch", () => {
  it("ligne conforme, ligne en cours, écarts de quantité / prix / référence, lignes non rattachées", () => {
    const r = threeWayMatch(po, [
      line({ po_line_id: "l1", reference: "mx 450", quantity: "2", unit_price: "1000" }),
      line({ po_line_id: "l2", quantity: "6", unit_price: "5" }), // facturé 6 > reçu 4
      line({ po_line_id: "l3", reference: "PSU-2", quantity: "1", unit_price: "250", discount_pct: "10" }), // net 225 ≠ 200, référence différente
      line({ description: "Frais de port", quantity: "1", unit_price: "30" }),
    ]);
    const [a, b, c] = r.rows;
    expect(a!.status).toBe("ok");
    expect(b!.status).toBe("ecart");
    expect(b!.gaps).toMatchObject({ overReceived: true, overOrdered: false });
    expect(c!.gaps).toMatchObject({ price: true, reference: true });
    expect(c!.priceDelta.toString()).toBe("25");
    expect(c!.invoicedPrices).toEqual(["225"]);
    expect(r.unmatched).toHaveLength(1);
    expect(r.summary).toMatchObject({ lines: 3, gaps: 2, ok: 1, unmatched: 1 });
  });
  it("avoir déduit des quantités ; réception partielle sans facture = en cours", () => {
    const r = threeWayMatch(po.slice(1, 2), [
      line({ po_line_id: "l2", quantity: "6", unit_price: "5" }),
      line({ invoice_id: "a1", number: "AV-1", kind: "avoir", po_line_id: "l2", quantity: "2", unit_price: "5" }),
    ]);
    expect(r.rows[0]!.invoiced.toString()).toBe("4");
    expect(r.rows[0]!.status).toBe("en_cours");
    expect(r.rows[0]!.invoices.map((i) => i.number)).toEqual(["F-1", "AV-1"]);
    expect(threeWayMatch(po.slice(1, 2), []).rows[0]!.toInvoice.toString()).toBe("4");
  });
});
