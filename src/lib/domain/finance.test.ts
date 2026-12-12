import { describe, expect, it } from "vitest";
import { bankDedupeKeys, invoiceOpen, parseBankStatement, projectFinance, suggestReconciliations, type FinInvoice } from "./finance";

const inv = (o: Partial<FinInvoice>): FinInvoice => ({
  id: "i", direction: "client", kind: "facture", status: "validee", po_id: null, amount_ht: 0, amount_ttc: 0, fx_rate: 1,
  due_date: null, allocated: 0, credited: 0, ...o,
});
const base = { currency: "EUR", today: "2026-06-30", contracts: [], budget: null, pos: [], invoices: [], expenses: [], allocations: [] };

describe("projectFinance", () => {
  it("commande → réception → facture → paiement partiel : aucun double comptage, deux devises", () => {
    // Commande en USD (taux 0,9 → EUR) : 10 × 100 USD = 900 EUR ; 6 reçus ; facture 600 USD HT (720 TTC) ; payé 300 USD
    const f = projectFinance({
      ...base,
      contracts: ["2000"], budget: "1200",
      pos: [{ id: "po1", status: "recue_partielle", fx_rate: "0.9", lines: [{ quantity: 10, received_qty: 6, unit_price: 100 }] }],
      invoices: [
        inv({ id: "s1", direction: "fournisseur", po_id: "po1", amount_ht: 600, amount_ttc: 720, fx_rate: "0.9", allocated: 300 }),
        inv({ id: "c1", amount_ht: 1000, amount_ttc: 1200, due_date: "2026-06-01", allocated: 500 }),
      ],
      allocations: [{ direction: "fournisseur", amount_project: "270" }, { direction: "client", amount_project: "500" }],
    });
    expect(f.committed.toString()).toBe("900");      // max(900 commandé, 540 facturé)
    expect(f.incurred.toString()).toBe("540");       // max(540 reçu, 540 facturé)
    expect(f.disbursed.toString()).toBe("270");      // le paiement n'ajoute pas de coût
    expect(f.payableOpen.toString()).toBe("378");    // (720 − 300) × 0,9
    expect(f.invoiced.toString()).toBe("1000");
    expect(f.collected.toString()).toBe("500");
    expect(f.receivableDue.toString()).toBe("700");  // échue, 1200 − 500
    expect(f.treasury.toString()).toBe("230");       // 500 − 270
    expect(f.remainingToCommit!.toString()).toBe("300");
    expect(f.estimatedFinalCost.toString()).toBe("1200"); // 540 encouru + 360 engagé non encouru + 300 budget non engagé
    expect(f.margin!.toString()).toBe("800");
    expect(f.marginRate!.toNumber()).toBeCloseTo(0.4);
    expect(f.overBudget).toBe(false);
  });

  it("audit : base TTC du taux d'encaissement, commandes non facturées TTC, notes à rembourser", () => {
    const f = projectFinance({
      ...base,
      // 10 × 100 HT à 20 % = 1 200 TTC commandés, tout reçu ; facturé 500 HT / 600 TTC → reste 600 TTC à facturer (reçu non facturé inclus)
      pos: [{ id: "po1", status: "recue", fx_rate: 1, lines: [{ quantity: 10, received_qty: 10, unit_price: 100, tax_pct: 20 }] }],
      invoices: [
        inv({ id: "s1", direction: "fournisseur", po_id: "po1", amount_ht: 500, amount_ttc: 600 }),
        inv({ id: "c1", amount_ht: 1000, amount_ttc: 1200 }),
        inv({ id: "a1", kind: "avoir", amount_ht: 100, amount_ttc: 120 }),
      ],
      expenses: [{ status: "approuvee", amount_ttc: 60, tax_amount: 10, fx_rate: 1 }, { status: "remboursee", amount_ttc: 30, tax_amount: 0, fx_rate: 1 }],
    });
    expect(f.invoicedTtc.toString()).toBe("1080"); // 1 200 − 120 TTC
    expect(f.invoiced.toString()).toBe("900");
    expect(f.uninvoicedTtc.toString()).toBe("600");
    expect(f.expensesToReimburse.toString()).toBe("60");
  });

  it("facture supérieure à la commande : l'engagé suit le facturé", () => {
    const f = projectFinance({
      ...base,
      pos: [{ id: "po1", status: "envoyee", fx_rate: 1, lines: [{ quantity: 1, received_qty: 0, unit_price: 100 }] }],
      invoices: [inv({ direction: "fournisseur", po_id: "po1", amount_ht: 130, amount_ttc: 130 })],
    });
    expect(f.committed.toString()).toBe("130");
    expect(f.incurred.toString()).toBe("130");
  });

  it("ignore demandes, commandes annulées, brouillons ; avoirs en négatif ; hors commande et frais comptés une fois", () => {
    const f = projectFinance({
      ...base, budget: "100",
      pos: [
        { id: "a", status: "demande", fx_rate: 1, lines: [{ quantity: 1, received_qty: 0, unit_price: 999 }] },
        { id: "b", status: "annulee", fx_rate: 1, lines: [{ quantity: 1, received_qty: 0, unit_price: 999 }] },
      ],
      invoices: [
        inv({ direction: "fournisseur", amount_ht: 50, amount_ttc: 60 }),
        inv({ direction: "fournisseur", status: "brouillon", amount_ht: 500, amount_ttc: 600 }),
        inv({ direction: "client", amount_ht: 200, amount_ttc: 240 }),
        inv({ direction: "client", kind: "avoir", amount_ht: 50, amount_ttc: 60 }),
      ],
      expenses: [{ status: "remboursee", amount_ttc: 120, tax_amount: 20, fx_rate: 1 }, { status: "soumise", amount_ttc: 999, tax_amount: 0, fx_rate: 1 }],
    });
    expect(f.committed.toString()).toBe("150");
    expect(f.incurred.toString()).toBe("150");
    expect(f.invoiced.toString()).toBe("150");
    expect(f.disbursed.toString()).toBe("120");
    expect(f.overBudget).toBe(true);
    expect(f.margin).toBeNull();
  });

  it("reste dû : avoirs et paiements imputés, jamais négatif", () => {
    expect(invoiceOpen(inv({ amount_ttc: 100, allocated: 30, credited: 20 })).toString()).toBe("50");
    expect(invoiceOpen(inv({ amount_ttc: 100, allocated: 100, credited: 20 })).toString()).toBe("0");
    expect(invoiceOpen(inv({ amount_ttc: 100, status: "brouillon" })).toString()).toBe("0");
  });

  it("arrondit selon la devise (DJF sans décimales)", () => {
    const f = projectFinance({ ...base, currency: "DJF", contracts: ["1000.6"] });
    expect(f.contracted.toString()).toBe("1001");
  });
});

describe("banque", () => {
  it("lit un relevé débit/crédit au format français", () => {
    const { lines, errors } = parseBankStatement([
      ["Relevé compte"], ["Date", "Libellé", "Débit", "Crédit", "Référence"],
      ["03/06/2026", "VIR CHU DEMO FAC-001", "", "1 200,00", "FAC-001"],
      ["05/06/2026", "PRLV FOURNISSEUR A", "648,00", "", ""],
      ["", "", "", "", ""], ["xx", "ligne invalide", "", "", ""],
    ]);
    expect(lines).toEqual([
      { booked_on: "2026-06-03", amount: "1200.00", label: "VIR CHU DEMO FAC-001", reference: "FAC-001", row: 3 },
      { booked_on: "2026-06-05", amount: "-648.00", label: "PRLV FOURNISSEUR A", reference: null, row: 4 },
    ]);
    expect(errors).toBe(1);
  });

  it("dédoublonne de façon stable et distingue les lignes identiques", () => {
    const l = { booked_on: "2026-06-01", amount: "10.00", label: "Frais", reference: null };
    const k = bankDedupeKeys([l, l]);
    expect(k[0]).not.toBe(k[1]);
    expect(bankDedupeKeys([l])[0]).toBe(k[0]);
  });

  it("suggère un rapprochement par montant signé et date, une seule fois par paiement", () => {
    const s = suggestReconciliations(
      [{ id: "t1", booked_on: "2026-06-03", amount: "1200.00", label: "VIR CHU FAC-001", reference: null },
        { id: "t2", booked_on: "2026-06-04", amount: "1200.00", label: "autre", reference: null },
        { id: "t3", booked_on: "2026-06-05", amount: "-648.00", label: "PRLV", reference: null }],
      [{ id: "p1", paid_on: "2026-06-02", amount: "1200", direction: "encaissement", reference: "FAC-001", org_name: "CHU" },
        { id: "p2", paid_on: "2026-07-30", amount: "648", direction: "decaissement", reference: null, org_name: "X" }],
    );
    expect(s).toEqual([{ transactionId: "t1", paymentId: "p1", score: expect.any(Number) }]);
  });
});

describe("factures en lignes", () => {
  it("montants de ligne (remise puis TVA, arrondis au centime) et rapprochement commande", async () => {
    const { invoiceLineAmounts, poLineMatch } = await import("./finance");
    const a = invoiceLineAmounts({ quantity: "6", unit_price: "250", discount_pct: "10", tax_pct: "20" });
    expect([a.ht.toString(), a.tax.toString(), a.ttc.toString()]).toEqual(["1350", "270", "1620"]);
    expect(invoiceLineAmounts({ quantity: "1", unit_price: "80.555", discount_pct: "0", tax_pct: "20" }).tax.toString()).toBe("16.11");
    const po = { unit_price: "250", quantity: "10", received_qty: "6", billed_other: "4" };
    expect(poLineMatch({ quantity: "2", unit_price: "250", discount_pct: "0" }, po)).toMatchObject({ priceGap: false, overReceived: false });
    expect(poLineMatch({ quantity: "3", unit_price: "260", discount_pct: "0" }, po)).toMatchObject({ priceGap: true, overReceived: true, overOrdered: false });
    expect(poLineMatch({ quantity: "2", unit_price: "250", discount_pct: "10" }, po).priceGap).toBe(true);
  });
});
