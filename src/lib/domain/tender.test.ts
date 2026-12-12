import { describe, expect, it } from "vitest";
import { complianceLink, complianceSummary, followUp, landedGaps } from "./tender";

describe("matrice de conformité", () => {
  it("taux, éliminatoires et prêt à déposer", () => {
    const s = complianceSummary([
      { category: "administratif", status: "conforme", eliminatory: true },
      { category: "administratif", status: "sans_objet", eliminatory: false },
      { category: "technique", status: "partiel", eliminatory: false },
      { category: "technique", status: "non_conforme", eliminatory: true },
      { category: "technique", status: "a_verifier", eliminatory: true },
    ]);
    expect(s.administratif.rate).toBe(100);
    expect(s.administratif.ready).toBe(true);
    expect(s.technique.rate).toBe(0);
    expect(s.technique.eliminatoryKo).toBe(1);
    expect(s.technique.eliminatoryPending).toBe(1);
    expect(s.global.applicable).toBe(4);
    expect(s.global.rate).toBe(25);
    expect(s.global.ready).toBe(false);
    expect(complianceSummary([]).global.ready).toBe(false);
  });

  it("éliminatoire partiel = bloquant ; partiel non éliminatoire toléré", () => {
    const s = complianceSummary([
      { category: "administratif", status: "partiel", eliminatory: true },
      { category: "technique", status: "partiel", eliminatory: false },
      { category: "technique", status: "conforme", eliminatory: true },
    ]);
    expect(s.administratif.eliminatoryKo).toBe(1);
    expect(s.administratif.ready).toBe(false);
    expect(s.technique.ready).toBe(true);
    expect(s.global.ready).toBe(false);
  });

  it("audit 2026-12 : éliminatoire « sans objet » non justifiée et matrice incomplète empêchent « prêt à déposer »", () => {
    const base = [
      { category: "administratif", status: "conforme", eliminatory: true },
      { category: "technique", status: "sans_objet", eliminatory: true, response: "  " },
    ] as const;
    const s = complianceSummary([...base]);
    expect(s.technique.eliminatoryUnjustified).toBe(1);
    expect(s.global.ready).toBe(false);
    const justified = complianceSummary([base[0], { ...base[1], response: "Lot hors périmètre [FICTIF]" }]);
    expect(justified.global.eliminatoryUnjustified).toBe(0);
    expect(justified.global.ready).toBe(true);
    // Besoin non repris : la matrice n'est pas prête
    const incomplete = complianceSummary([base[0], { ...base[1], response: "Lot hors périmètre [FICTIF]" }], 2);
    expect(incomplete.global.missing).toBe(2);
    expect(incomplete.global.ready).toBe(false);
    expect(incomplete.administratif.ready).toBe(true);
  });
});

describe("échéancier des réponses attendues", () => {
  it("relance tous les 5 jours, veille d'échéance, retard", () => {
    expect(followUp({ status: "a_envoyer", sent_on: null, last_reminder_on: null, due_date: null }, "2026-12-11")).toEqual({ state: "non_envoyee", next: null });
    expect(followUp({ status: "envoyee", sent_on: "2026-12-01", last_reminder_on: null, due_date: "2026-12-30" }, "2026-12-11")).toEqual({ state: "a_relancer", next: "2026-12-06" });
    expect(followUp({ status: "relancee", sent_on: "2026-12-01", last_reminder_on: "2026-12-10", due_date: "2026-12-30" }, "2026-12-11")).toEqual({ state: "en_attente", next: "2026-12-15" });
    expect(followUp({ status: "envoyee", sent_on: "2026-12-10", last_reminder_on: null, due_date: "2026-12-13" }, "2026-12-11")).toEqual({ state: "en_attente", next: "2026-12-12" });
    expect(followUp({ status: "envoyee", sent_on: "2026-12-01", last_reminder_on: null, due_date: "2026-12-09" }, "2026-12-11").state).toBe("en_retard");
  });
});

describe("coût rendu destination", () => {
  it("composantes attendues selon l'Incoterm", () => {
    expect(landedGaps("EXW", { transport: 100 })).toEqual(["insurance", "customs", "destination"]);
    expect(landedGaps("CIF", { customs: 10, destination: 5 })).toEqual([]);
    expect(landedGaps("DDP", {})).toEqual([]);
    expect(landedGaps(null, { transport: 1, insurance: 1, customs: 1 })).toEqual(["destination"]);
  });
});

describe("comparatif ↔ matrice", () => {
  const pick = { supplier: "Alpha", designation: "Moniteur", brand: "Marque", model: "M1", conformity: "partiel" as const, offers: 2, basis: "retenu" as const, cheapestSupplier: "Alpha" };
  it("suggestion depuis le fournisseur retenu ; incohérences signalées", () => {
    expect(complianceLink("a_verifier", pick)).toEqual({ suggested: "partiel", response: "Marque M1 — Alpha", inconsistent: false, notAssessed: false });
    expect(complianceLink("conforme", pick).inconsistent).toBe(true);
    expect(complianceLink("conforme", null)).toEqual({ suggested: null, response: null, inconsistent: true, notAssessed: false });
    expect(complianceLink("a_verifier", { ...pick, brand: null, model: null }).response).toBe("Moniteur — Alpha");
  });

  it("audit 2026-12 : le moins-disant n'est qu'indicatif, jamais appliqué ni considéré comme retenu", () => {
    const cheapest = { ...pick, basis: "moins_disant" as const, conformity: "conforme" as const };
    expect(complianceLink("a_verifier", cheapest)).toEqual({ suggested: null, response: null, inconsistent: false, notAssessed: false });
    // « conforme » dans la matrice sans fournisseur retenu : incohérent
    expect(complianceLink("conforme", cheapest).inconsistent).toBe(true);
    expect(complianceLink("conforme", { ...pick, basis: "retenu_caduc" }).suggested).toBeNull();
  });

  it("audit 2026-12 : conformité fournisseur non renseignée signalée sur l'offre retenue", () => {
    const l = complianceLink("conforme", { ...pick, conformity: null });
    expect(l.notAssessed).toBe(true);
    expect(l.suggested).toBeNull();
    expect(l.inconsistent).toBe(false);
  });
});
