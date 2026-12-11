import { z } from "zod";
import type { ProjectType } from "./enums";

/**
 * Modèles de projet par nature : le projet reste le référentiel central, ses écrans s'adaptent.
 * Une nature fixe les phases (jalons), les indicateurs de la synthèse, les documents générables
 * et les champs propres au formulaire. Chaque projet peut personnaliser son modèle (projects.template_config).
 */
export const NATURES = ["ingenierie", "installation", "pre_installation", "maintenance", "fourniture", "audit", "generique"] as const;
export type Nature = (typeof NATURES)[number];

export const NATURE_OF_TYPE: Record<ProjectType, Nature> = {
  ingenierie: "ingenierie",
  installation: "installation",
  pre_installation: "pre_installation",
  oxygene: "pre_installation",
  maintenance: "maintenance",
  vente: "fourniture",
  audit: "audit",
  conseil: "audit",
  autre: "generique",
};

/** Indicateurs calculés sur les données réelles du projet (aucune valeur saisie à la main). */
export const INDICATORS = [
  "phases", "milestones_late", "equipment", "installations", "mes", "trainings", "authorized", "measurements",
  "preventive_overdue", "work_orders_open", "parts_moves", "contracts", "po_open", "po_received",
  "reservations_open", "actions_open", "risks_open", "documents",
] as const;
export type Indicator = (typeof INDICATORS)[number];

/** Documents générés (PDF aux couleurs K'BIO) : chaque document assemble des blocs. */
export const DOC_KINDS = ["fiche_projet", "note_avancement", "pv_reception", "fiche_prerequis", "rapport_parc", "bordereau_livraison", "rapport_audit"] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export const DOC_BLOCKS = ["data", "phases", "indicators", "equipment", "measurements", "reservations", "orders", "actions", "risks", "signatures"] as const;
export type DocBlock = (typeof DOC_BLOCKS)[number];
export const DOC_LAYOUT: Record<DocKind, DocBlock[]> = {
  fiche_projet: ["data", "phases", "indicators"],
  note_avancement: ["phases", "indicators", "actions", "risks"],
  pv_reception: ["data", "phases", "equipment", "reservations", "signatures"],
  fiche_prerequis: ["data", "equipment", "measurements", "reservations", "signatures"],
  rapport_parc: ["data", "indicators", "equipment"],
  bordereau_livraison: ["data", "orders", "equipment", "signatures"],
  rapport_audit: ["data", "phases", "indicators", "risks", "actions"],
};

export type FieldType = "text" | "number" | "date";
export interface NatureField { key: string; type: FieldType }

export interface NatureTemplate {
  phases: string[];
  indicators: Indicator[];
  documents: DocKind[];
  fields: NatureField[];
}

export const NATURE_TEMPLATES: Record<Nature, NatureTemplate> = {
  ingenierie: {
    phases: ["APS", "APD", "DCE", "Flux", "Livrables"],
    indicators: ["phases", "milestones_late", "actions_open", "risks_open", "documents"],
    documents: ["fiche_projet", "note_avancement"],
    fields: [{ key: "moa", type: "text" }, { key: "surface_m2", type: "number" }, { key: "beds", type: "number" }, { key: "services", type: "text" }],
  },
  installation: {
    phases: ["Réception", "Dispatching", "MES", "Formation", "PV"],
    indicators: ["phases", "equipment", "installations", "mes", "trainings", "authorized", "reservations_open"],
    documents: ["fiche_projet", "pv_reception"],
    fields: [{ key: "planned_equipment", type: "number" }, { key: "delivery_site", type: "text" }, { key: "target_mes", type: "date" }],
  },
  pre_installation: {
    phases: ["Prérequis", "Installation", "Mesures", "Qualification"],
    indicators: ["phases", "equipment", "installations", "measurements", "reservations_open"],
    documents: ["fiche_projet", "fiche_prerequis"],
    fields: [{ key: "room", type: "text" }, { key: "power_supply", type: "text" }, { key: "fluids", type: "text" }, { key: "constraints", type: "text" }],
  },
  maintenance: {
    phases: ["Parc", "Préventif", "Curatif", "Pièces", "Contrats"],
    indicators: ["equipment", "preventive_overdue", "work_orders_open", "parts_moves", "contracts"],
    documents: ["fiche_projet", "rapport_parc"],
    fields: [{ key: "fleet_size", type: "number" }, { key: "contract_ref", type: "text" }, { key: "sla_hours", type: "number" }, { key: "preventive_frequency", type: "text" }],
  },
  fourniture: {
    phases: ["Consultation", "Achat", "Transport", "Livraison"],
    indicators: ["phases", "po_open", "po_received", "equipment", "milestones_late"],
    documents: ["fiche_projet", "bordereau_livraison"],
    fields: [{ key: "incoterm", type: "text" }, { key: "delivery_place", type: "text" }, { key: "expected_delivery", type: "date" }],
  },
  audit: {
    phases: ["Inventaire", "Constats", "Analyse", "Recommandations"],
    indicators: ["phases", "equipment", "risks_open", "actions_open", "documents"],
    documents: ["fiche_projet", "rapport_audit"],
    fields: [{ key: "scope", type: "text" }, { key: "services_count", type: "number" }, { key: "audit_date", type: "date" }],
  },
  generique: {
    phases: [],
    indicators: ["phases", "milestones_late", "actions_open", "risks_open"],
    documents: ["fiche_projet"],
    fields: [],
  },
};

/** Personnalisation par projet : toutes les clés sont optionnelles (absente = modèle de la nature). */
export const templateConfigSchema = z.object({
  phases: z.array(z.string().trim().min(1).max(80)).max(15).optional(),
  indicators: z.array(z.enum(INDICATORS)).max(INDICATORS.length).optional(),
  documents: z.array(z.enum(DOC_KINDS)).max(DOC_KINDS.length).optional(),
  extraFields: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
});
export type TemplateConfig = z.infer<typeof templateConfigSchema>;

export function parseTemplateConfig(raw: unknown): TemplateConfig {
  const r = templateConfigSchema.safeParse(raw ?? {});
  return r.success ? r.data : {};
}

/** Clé de donnée d'un champ ajouté par l'utilisateur. */
export function extraFieldKey(label: string): string {
  return "x_" + norm(label).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
}

export interface EffectiveTemplate extends NatureTemplate { nature: Nature; extraFields: { key: string; label: string }[]; customized: boolean }

export function effectiveTemplate(type: ProjectType, rawConfig: unknown): EffectiveTemplate {
  const nature = NATURE_OF_TYPE[type] ?? "generique";
  const base = NATURE_TEMPLATES[nature];
  const c = parseTemplateConfig(rawConfig);
  const dedupe = <T,>(xs: T[]) => [...new Set(xs)];
  const extra = dedupe((c.extraFields ?? []).map((l) => l.trim())).map((label) => ({ key: extraFieldKey(label), label }))
    .filter((f, i, all) => f.key.length > 2 && all.findIndex((g) => g.key === f.key) === i);
  return {
    nature,
    phases: c.phases ? dedupe(c.phases.map((p) => p.trim())) : base.phases,
    indicators: c.indicators ? INDICATORS.filter((k) => c.indicators!.includes(k)) : base.indicators,
    documents: c.documents ? DOC_KINDS.filter((k) => c.documents!.includes(k)) : base.documents,
    fields: base.fields,
    extraFields: extra,
    customized: Object.keys(c).length > 0,
  };
}

/** Données de nature : on ne garde que les champs du modèle, typés ; vide = supprimé. */
export function sanitizeNatureData(tpl: Pick<EffectiveTemplate, "fields" | "extraFields">, input: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const f of tpl.fields) {
    const v = String(input[f.key] ?? "").trim();
    if (!v) continue;
    if (f.type === "number") {
      const n = Number(v.replace(/\s/g, "").replace(",", "."));
      if (!Number.isFinite(n) || Math.abs(n) > 1e12) throw new Error("NATURE_FIELD");
      out[f.key] = n;
    } else if (f.type === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new Error("NATURE_FIELD");
      out[f.key] = v;
    } else {
      out[f.key] = v.slice(0, 500);
    }
  }
  for (const f of tpl.extraFields) {
    const v = String(input[f.key] ?? "").trim();
    if (v) out[f.key] = v.slice(0, 500);
  }
  return out;
}

export function norm(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export type PhaseState = "fait" | "en_cours" | "en_retard" | "a_venir" | "sans_jalon";
export interface MilestoneLite { id: string; title: string; due: string; status: string; achieved: string | null }
export interface PhaseProgress { label: string; state: PhaseState; milestone: MilestoneLite | null }

/**
 * Avancement des phases : chaque phase est rapprochée du jalon dont le titre commence par son libellé
 * (accents et casse ignorés). Un jalon atteint ou annulé clôt la phase ; la première phase ouverte est « en cours ».
 */
export function phaseProgress(phases: string[], milestones: MilestoneLite[], today: string): { phases: PhaseProgress[]; done: number; current: number } {
  const used = new Set<string>();
  const list: PhaseProgress[] = phases.map((label) => {
    const n = norm(label);
    const m = milestones.find((x) => !used.has(x.id) && norm(x.title) === n)
      ?? milestones.find((x) => !used.has(x.id) && norm(x.title).startsWith(n));
    if (m) used.add(m.id);
    let state: PhaseState;
    if (!m) state = "sans_jalon";
    else if (m.status === "atteint" || m.status === "annule" || m.achieved) state = "fait";
    else if (m.due < today) state = "en_retard";
    else state = "a_venir";
    return { label, state, milestone: m ?? null };
  });
  const current = list.findIndex((p) => p.state !== "fait");
  if (current >= 0 && list[current]!.state === "a_venir") list[current]!.state = "en_cours";
  return { phases: list, done: list.filter((p) => p.state === "fait").length, current };
}

/** Jalons à créer pour les phases sans jalon, espacés de 14 jours après la dernière échéance connue. */
export function missingPhaseMilestones(progress: PhaseProgress[], start: string): { title: string; due: string }[] {
  let last = progress.reduce((acc, p) => (p.milestone && p.milestone.due > acc ? p.milestone.due : acc), start);
  const out: { title: string; due: string }[] = [];
  for (const p of progress) {
    if (p.milestone) { if (p.milestone.due > last) last = p.milestone.due; continue; }
    const d = new Date(`${last}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 14);
    last = d.toISOString().slice(0, 10);
    out.push({ title: p.label, due: last });
  }
  return out;
}

const BIO_INDICATORS: Indicator[] = ["equipment", "installations", "mes", "trainings", "authorized", "measurements", "preventive_overdue", "work_orders_open", "parts_moves"];
/** Indicateurs masqués quand le rôle ne voit pas le module source (sinon un zéro trompeur). */
export function indicatorAllowed(k: Indicator, access: { bio: boolean; purchases: boolean; finance: boolean }): boolean {
  if (BIO_INDICATORS.includes(k)) return access.bio;
  if (k === "po_open" || k === "po_received") return access.purchases;
  if (k === "contracts") return access.finance;
  return true;
}
