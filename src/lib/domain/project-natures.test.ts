import { describe, expect, it } from "vitest";
import { PROJECT_TYPES } from "./enums";
import { PROJECT_TEMPLATES } from "./projects";
import {
  DOC_KINDS, DOC_LAYOUT, effectiveTemplate, extraFieldKey, missingPhaseMilestones, NATURE_OF_TYPE, NATURE_TEMPLATES,
  phaseProgress, sanitizeNatureData,
} from "./project-natures";

describe("natures de projet", () => {
  it("chaque type a une nature, et les jalons du modèle sont les phases", () => {
    for (const t of PROJECT_TYPES) {
      expect(NATURE_TEMPLATES[NATURE_OF_TYPE[t]]).toBeDefined();
      expect(PROJECT_TEMPLATES[t].milestones).toEqual(NATURE_TEMPLATES[NATURE_OF_TYPE[t]].phases);
    }
    expect(NATURE_TEMPLATES.ingenierie.phases).toEqual(["APS", "APD", "DCE", "Flux", "Livrables"]);
    expect(NATURE_TEMPLATES.installation.phases).toEqual(["Réception", "Dispatching", "MES", "Formation", "PV"]);
    expect(NATURE_TEMPLATES.pre_installation.phases).toEqual(["Prérequis", "Installation", "Mesures", "Qualification"]);
    expect(NATURE_TEMPLATES.maintenance.phases).toEqual(["Parc", "Préventif", "Curatif", "Pièces", "Contrats"]);
    expect(NATURE_TEMPLATES.fourniture.phases).toEqual(["Consultation", "Achat", "Transport", "Livraison"]);
    expect(NATURE_TEMPLATES.audit.phases).toEqual(["Inventaire", "Constats", "Analyse", "Recommandations"]);
    for (const k of DOC_KINDS) expect(DOC_LAYOUT[k].length).toBeGreaterThan(0);
  });

  it("la personnalisation remplace phases, indicateurs, documents et ajoute des champs", () => {
    const base = effectiveTemplate("installation", {});
    expect(base.customized).toBe(false);
    const c = effectiveTemplate("installation", {
      phases: [" Réception ", "Essais", "Essais"], indicators: ["mes", "equipment"], documents: ["pv_reception"], extraFields: ["N° de lot", "n° de LOT"],
    });
    expect(c.customized).toBe(true);
    expect(c.phases).toEqual(["Réception", "Essais"]);
    expect(c.indicators).toEqual(["equipment", "mes"]); // ordre du catalogue
    expect(c.documents).toEqual(["pv_reception"]);
    expect(c.extraFields).toEqual([{ key: "x_n_de_lot", label: "N° de lot" }]);
    // configuration invalide : ignorée (modèle de la nature)
    expect(effectiveTemplate("audit", { indicators: ["inconnu"] }).indicators).toEqual(NATURE_TEMPLATES.audit.indicators);
    expect(extraFieldKey("Équipe médicale")).toBe("x_equipe_medicale");
  });

  it("données de nature typées ; champs hors modèle écartés", () => {
    const tpl = effectiveTemplate("installation", { extraFields: ["Lot"] });
    expect(sanitizeNatureData(tpl, { planned_equipment: "1 200,5", target_mes: "2026-03-01", delivery_site: "  Bloc A ", x_lot: "L1", hack: "x" }))
      .toEqual({ planned_equipment: 1200.5, target_mes: "2026-03-01", delivery_site: "Bloc A", x_lot: "L1" });
    expect(sanitizeNatureData(tpl, { planned_equipment: "" })).toEqual({});
    expect(() => sanitizeNatureData(tpl, { planned_equipment: "abc" })).toThrow("NATURE_FIELD");
    expect(() => sanitizeNatureData(tpl, { target_mes: "01/03/2026" })).toThrow("NATURE_FIELD");
  });

  it("avancement des phases à partir des jalons", () => {
    const ms = [
      { id: "1", title: "Réception matériel", due: "2026-01-10", status: "atteint", achieved: "2026-01-09" },
      { id: "2", title: "dispatching", due: "2026-01-20", status: "prevu", achieved: null },
      { id: "3", title: "MES", due: "2026-03-01", status: "prevu", achieved: null },
    ];
    const r = phaseProgress(["Réception", "Dispatching", "MES", "Formation", "PV"], ms, "2026-02-01");
    expect(r.phases.map((p) => p.state)).toEqual(["fait", "en_retard", "a_venir", "sans_jalon", "sans_jalon"]);
    expect(r.done).toBe(1);
    expect(r.current).toBe(1);
    const r2 = phaseProgress(["Réception", "Dispatching", "MES"], ms.map((m) => (m.id === "2" ? { ...m, status: "atteint" } : m)), "2026-02-01");
    expect(r2.phases[2]!.state).toBe("en_cours");
    expect(missingPhaseMilestones(r.phases, "2025-12-01")).toEqual([
      { title: "Formation", due: "2026-03-15" }, { title: "PV", due: "2026-03-29" },
    ]);
  });
});
