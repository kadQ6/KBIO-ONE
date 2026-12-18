import { describe, expect, it } from "vitest";
import { dossierSteps, type DossierInput } from "./purchase-dossier";

const base: DossierInput = { status: "envoyee", totalTtc: "15000", paid: "0", shippedOn: null, trackingRef: null, arrivedOn: null, receivedUnits: 0, fleet: [] };
const state = (i: DossierInput) => Object.fromEntries(dossierSteps(i).steps.map((s) => [s.key, s.state]));

describe("dossier d'achat — étapes", () => {
  it("commande envoyée non payée : étape courante = payer", () => {
    expect(dossierSteps(base).current).toBe("payer");
    expect(state(base).commander).toBe("done");
  });
  it("acompte = partiel ; solde à 99 % = payé", () => {
    expect(state({ ...base, paid: "4500" }).payer).toBe("partial");
    expect(state({ ...base, paid: "14900" }).payer).toBe("done");
  });
  it("sans droits finances : paiement masqué, ne bloque pas", () => {
    const r = dossierSteps({ ...base, paid: null, trackingRef: "AWB 123" });
    expect(r.steps.find((s) => s.key === "payer")!.state).toBe("hidden");
    expect(r.current).toBe("acheminer");
  });
  it("reçue, au parc, stockée, livrée puis installée : tout est fait", () => {
    const i: DossierInput = { ...base, status: "recue", paid: "15000", arrivedOn: "2026-12-01", receivedUnits: 1,
      fleet: [{ storageLocation: "Magasin A3", deliveredOn: null, stage: "receptionne" }] };
    expect(dossierSteps(i).current).toBe("livrer");
    const done = { ...i, fleet: [{ storageLocation: "Magasin A3", deliveredOn: "2026-12-10", stage: "installe" }] };
    expect(dossierSteps(done).current).toBeNull();
    expect(Object.values(state(done)).every((s) => s === "done")).toBe(true);
  });
  it("unités reçues pas encore entrées au parc : stockage non terminé", () => {
    expect(state({ ...base, status: "recue", paid: "15000", receivedUnits: 2, fleet: [{ storageLocation: "A1", deliveredOn: null, stage: "receptionne" }] }).stocker).toBe("partial");
  });
  it("commande annulée : aucune étape courante", () => {
    expect(dossierSteps({ ...base, status: "annulee" }).current).toBeNull();
  });
});
