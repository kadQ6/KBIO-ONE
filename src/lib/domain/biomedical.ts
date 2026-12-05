/** Biomédical : référentiels, import de parc, charge utile d'intervention hors ligne. Partagé client/serveur. */
import { z } from "zod";
import { detectColumns, normHeader, parseLooseDate } from "./tabular";

export const EQUIPMENT_STATUSES = ["en_service", "en_panne", "en_maintenance", "en_stock", "hors_service", "reforme"] as const;
export const CRITICALITIES = ["faible", "moyenne", "haute", "vitale"] as const;
export const INTERVENTION_TYPES = ["installation", "mes", "preventive", "corrective", "formation", "controle"] as const;
export const INTERVENTION_RESULTS = ["conforme", "conforme_reserves", "non_conforme"] as const;
export const INTERVENTION_STATUSES = ["brouillon", "terminee", "validee", "annulee"] as const;
export const AUTHORIZATION_STATUSES = ["non_demandee", "autorisee", "refusee"] as const;
export const SIGNER_ROLES = ["intervenant", "client", "formateur", "participant"] as const;
export const STOCK_KINDS = ["entree", "sortie", "ajustement"] as const;

/* ------------------------------------------------------------------ Import de parc */
export const EQUIPMENT_FIELDS = ["code", "designation", "family", "manufacturer", "model", "serial_number", "location", "status", "criticality", "commissioned_on", "warranty_end", "notes"] as const;
export type EquipmentField = (typeof EQUIPMENT_FIELDS)[number];
export type EquipmentMapping = Partial<Record<EquipmentField, number>>;

const SYNONYMS: Record<EquipmentField, string[]> = {
  code: ["code", "id interne", "identifiant", "n inventaire", "inventaire", "asset", "asset id", "tag", "code interne"],
  designation: ["designation", "désignation", "description", "libelle", "libellé", "equipement", "équipement", "type d'equipement", "nom"],
  family: ["famille", "family", "categorie", "catégorie", "classe"],
  manufacturer: ["fabricant", "marque", "manufacturer", "brand", "constructeur"],
  model: ["modele", "modèle", "model", "reference modele"],
  serial_number: ["n serie", "n° serie", "numero de serie", "numéro de série", "serie", "sn", "serial", "serial number", "s n"],
  location: ["localisation", "service", "salle", "emplacement", "location", "local"],
  status: ["etat", "état", "statut", "status"],
  criticality: ["criticite", "criticité", "criticality", "classe de risque"],
  commissioned_on: ["mise en service", "date de mise en service", "date mes", "commissioning", "installe le", "date installation"],
  warranty_end: ["fin de garantie", "garantie", "warranty", "fin garantie"],
  notes: ["observations", "remarques", "commentaire", "commentaires", "notes"],
};

export function detectEquipmentMapping(rows: unknown[][]) {
  return detectColumns(rows, EQUIPMENT_FIELDS, SYNONYMS);
}

export function mapStatus(v: unknown): (typeof EQUIPMENT_STATUSES)[number] | null {
  const s = normHeader(v);
  if (!s) return null;
  if (/reform/.test(s)) return "reforme";
  if (/hors service|^hs$|^h s$/.test(s)) return "hors_service";
  if (/panne|defectu|broken/.test(s)) return "en_panne";
  if (/maintenance|reparation/.test(s)) return "en_maintenance";
  if (/stock|magasin/.test(s)) return "en_stock";
  if (/service|fonction|^ok$|bon|operation|in use/.test(s)) return "en_service";
  return null;
}

export function mapCriticality(v: unknown): (typeof CRITICALITIES)[number] | null {
  const s = normHeader(v);
  if (!s) return null;
  if (/vital|critique|critical|iii|^3$|^4$/.test(s)) return "vitale";
  if (/haut|high|elev|^2b$/.test(s)) return "haute";
  if (/moy|medium|^2$|^2a$/.test(s)) return "moyenne";
  if (/faible|bas|low|^1$/.test(s)) return "faible";
  return null;
}

export interface ParsedEquipment {
  row: number; code: string | null; designation: string; family: string | null; manufacturer: string | null; model: string | null;
  serial_number: string | null; location: string | null; status: (typeof EQUIPMENT_STATUSES)[number]; criticality: (typeof CRITICALITIES)[number];
  commissioned_on: string | null; warranty_end: string | null; notes: string | null; warnings: string[];
}

const cell = (r: unknown[], i: number | undefined) => (i === undefined ? null : String(r[i] ?? "").trim() || null);
/** Clé de doublon : fabricant + modèle + n° de série (normalisés), sinon code interne. */
export const dedupeKey = (e: { code?: string | null; manufacturer?: string | null; model?: string | null; serial_number?: string | null }) =>
  e.serial_number ? `sn:${normHeader(e.manufacturer)}|${normHeader(e.model)}|${normHeader(e.serial_number)}` : e.code ? `code:${e.code.toUpperCase()}` : null;

/** Convertit les lignes (désignation obligatoire) ; signale valeurs non reconnues et doublons internes au fichier. */
export function parseEquipmentRows(rows: unknown[][], headerRow: number, m: EquipmentMapping): ParsedEquipment[] {
  const out: ParsedEquipment[] = [];
  const seen = new Set<string>();
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const designation = cell(r, m.designation);
    if (!designation) continue;
    const warnings: string[] = [];
    const rawStatus = cell(r, m.status), rawCrit = cell(r, m.criticality);
    const status = mapStatus(rawStatus), criticality = mapCriticality(rawCrit);
    if (rawStatus && !status) warnings.push("status");
    if (rawCrit && !criticality) warnings.push("criticality");
    const rawCode = cell(r, m.code);
    const code = rawCode && /^[A-Za-z0-9._/-]{1,40}$/.test(rawCode) ? rawCode.toUpperCase() : null;
    if (rawCode && !code) warnings.push("code");
    const rawC = cell(r, m.commissioned_on), rawW = cell(r, m.warranty_end);
    const commissioned_on = parseLooseDate(rawC), warranty_end = parseLooseDate(rawW);
    if ((rawC && !commissioned_on) || (rawW && !warranty_end)) warnings.push("date");
    const e: ParsedEquipment = {
      row: i + 1, code, designation: designation.slice(0, 300), family: cell(r, m.family), manufacturer: cell(r, m.manufacturer), model: cell(r, m.model),
      serial_number: cell(r, m.serial_number), location: cell(r, m.location), status: status ?? "en_service", criticality: criticality ?? "moyenne",
      commissioned_on, warranty_end, notes: cell(r, m.notes), warnings,
    };
    const k = dedupeKey(e);
    if (k && seen.has(k)) warnings.push("duplicateInFile");
    if (k) seen.add(k);
    out.push(e);
  }
  return out;
}

/* ------------------------------------------------------------------ Maintenance */
export function planState(nextDue: string, today: string, horizonDays = 30): "overdue" | "soon" | "ok" {
  if (nextDue < today) return "overdue";
  const lim = new Date(Date.parse(today) + horizonDays * 86_400_000).toISOString().slice(0, 10);
  return nextDue <= lim ? "soon" : "ok";
}

/* ------------------------------------------------------------------ Intervention hors ligne */
const s = (max: number) => z.string().trim().max(max);
const optS = (max: number) => s(max).nullish().transform((v) => v || null);
const num = z.string().trim().transform((v) => v.replace(/\s/g, "").replace(",", ".")).pipe(z.string().regex(/^-?\d+(\.\d+)?$/));
const optNum = num.nullish().or(z.literal("")).transform((v) => v || null);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const interventionDraftSchema = z.object({
  client_uuid: z.uuid(),
  project_id: z.uuid(),
  site_id: z.uuid().nullish().or(z.literal("")).transform((v) => v || null),
  types: z.array(z.enum(INTERVENTION_TYPES)).min(1),
  title: s(300).min(1),
  started_on: day,
  ended_on: day.nullish().or(z.literal("")).transform((v) => v || null),
  co_workers: optS(500),
  work_done: optS(20000),
  result: z.enum(INTERVENTION_RESULTS).nullish().or(z.literal("")).transform((v) => v || null),
  recommendations: optS(10000),
  duration_hours: optNum,
  finished: z.boolean().default(false),
  equipment_codes: z.array(s(40).min(1)).max(200).default([]),
  measurements: z.array(z.object({
    label: s(200).min(1), value: num, unit: optS(30), equipment_code: optS(40),
    min_value: optNum, max_value: optNum, criterion_source: optS(500),
  }).refine((m) => (m.min_value === null && m.max_value === null) || !!m.criterion_source, { path: ["criterion_source"] })).max(200).default([]),
  attendees: z.array(z.object({ full_name: s(200).min(1), job_title: optS(200), organization: optS(200) })).max(500).default([]),
  reservations: z.array(z.object({ title: s(300).min(1), is_blocking: z.boolean(), equipment_code: optS(40), action_required: optS(2000) })).max(100).default([]),
  signatures: z.array(z.object({
    signer_name: s(200).min(1), signer_role: z.enum(SIGNER_ROLES),
    image_png: z.string().startsWith("data:image/png;base64,").max(300000), signed_at: z.iso.datetime(),
  })).max(20).default([]),
}).refine((d) => !d.finished || !!d.result, { path: ["result"] }).refine((d) => !d.ended_on || d.ended_on >= d.started_on, { path: ["ended_on"] });

export type InterventionDraft = z.input<typeof interventionDraftSchema>;

/** Empreinte stable d'une charge utile (détection de conflit à la resynchronisation). */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
