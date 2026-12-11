import { describe, expect, it } from "vitest";
import { classifyInbox, extractFields } from "./inbox";

describe("K'Inbox : 6 issues (2026-12-11)", () => {
  it("facture fournisseur : montant total, TVA, date, numéro", () => {
    const c = classifyInbox({ subject: "Facture FA-2026-118", body: "Total HT 1 000,00 €\nTVA 20 % : 200,00 €\nTotal TTC : 1 200,00 €\nDate : 05/12/2026", senderKinds: ["fournisseur"] });
    expect(c.outcome).toBe("facture");
    expect(c.confidence).toBe("haute");
    expect(c.extracted).toMatchObject({ amount: "1200.00", currency: "EUR", taxAmount: "200.00", date: "2026-12-05", number: "FA-2026-118" });
  });
  it("devis en tableur, prospect sur appel d'offres, dépense sur photo de ticket, rapport d'intervention", () => {
    expect(classifyInbox({ subject: "Offre", filenames: ["devis-moniteurs.xlsx"] }).outcome).toBe("devis_fournisseur");
    expect(classifyInbox({ subject: "Avis d'appel d'offres — équipement bloc", senderKinds: ["hopital"] }).outcome).toBe("prospect");
    expect(classifyInbox({ subject: "Ticket taxi aéroport", filenames: ["IMG_2031.jpg"], mimeTypes: ["image/jpeg"] }).outcome).toBe("depense");
    expect(classifyInbox({ subject: "Rapport d'intervention échographe", filenames: ["rapport.pdf"] }).outcome).toBe("rapport_technique");
  });
  it("sans indice : action projet, confiance faible", () => {
    const c = classifyInbox({ subject: "Bonjour", body: "Voici le document." });
    expect(c).toMatchObject({ outcome: "action_projet", confidence: "faible" });
  });
  it("extraction : plus grand montant avec devise, formats anglo-saxons, aucun montant", () => {
    expect(extractFields("Prix 12,50 € et 1 250,00 €")).toMatchObject({ amount: "1250.00", currency: "EUR" });
    expect(extractFields("Amount due: $2,450.75 on 2026-12-31")).toMatchObject({ amount: "2450.75", currency: "USD", date: "2026-12-31" });
    expect(extractFields("Pas de montant ici")).toMatchObject({ amount: null, currency: null, date: null });
  });
});
