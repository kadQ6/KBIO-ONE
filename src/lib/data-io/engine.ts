import "server-only";
import { can, type Capability, type Role } from "@/lib/auth/permissions";
import type { Tx } from "@/lib/db";
import { matchOption, matchReference, parseBool, parseDate, parseList, parseNumber, type IoField } from "@/lib/domain/data-io";
import { loadOptions } from "@/lib/queries/options";
import { RECORD_DEFS, type FieldSpec, type OptionSource, type RecordKind } from "@/lib/records/defs";
import type { OptionsMap } from "@/components/records/record-form";

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * Types de données ouverts à l'export (Excel / CSV / PDF) et, si `importable`, à l'import Excel / CSV.
 * `view` : capacité minimale pour exporter (le périmètre des lignes reste celui de la RLS).
 * L'import exige en plus la capacité d'écriture de RECORD_DEFS (même validation que le formulaire).
 * Exclus volontairement : RH (salaires), paie, comptes bancaires, factures (numérotation légale) à l'import.
 */
export const IO_KINDS = {
  organization: { view: "resources.view", importable: true },
  contact: { view: "resources.view", importable: true },
  site: { view: "resources.view", importable: true },
  project: { view: "projects.view", importable: true },
  activity: { view: "projects.view", importable: true },
  milestone: { view: "projects.view", importable: true },
  action: { view: "projects.view", importable: true },
  risk: { view: "projects.view", importable: true },
  reservation: { view: "projects.view", importable: false },
  opportunity: { view: "business.view", importable: true },
  tender: { view: "business.view", importable: true },
  rfq: { view: "business.view", importable: false },
  supplierQuote: { view: "business.view", importable: false },
  fxRate: { view: "purchases.view", importable: true },
  purchaseOrder: { view: "purchases.view", importable: false },
  contract: { view: "finance.view", importable: false },
  budgetLine: { view: "finance.project", importable: true },
  invoice: { view: "finance.view", importable: false },
  expense: { view: "finance.project", importable: true },
  payment: { view: "finance.view", importable: false },
  equipment: { view: "biomedical.view", importable: false },
  maintenancePlan: { view: "biomedical.view", importable: true },
  part: { view: "biomedical.view", importable: true },
  stockMovement: { view: "biomedical.view", importable: false },
  intervention: { view: "biomedical.view", importable: false },
  tool: { view: "biomedical.view", importable: true },
} satisfies Partial<Record<RecordKind, { view: Capability; importable: boolean }>>;
export type IoKind = keyof typeof IO_KINDS;
export const isIoKind = (k: string): k is IoKind => k in IO_KINDS;

/** PDF : 5 000 lignes (document lisible) ; tableurs : 50 000 lignes. Au-delà, l'export est marqué partiel (jamais en silence). */
export const MAX_ROWS = 5000;
export const MAX_SHEET_EXPORT_ROWS = 50_000;

/** Champs échangés : ceux du formulaire, plus le projet (masqué dans le formulaire car fourni par le contexte). */
export function ioFields(kind: IoKind, opts: { projectFixed?: boolean } = {}): FieldSpec[] {
  const fields = RECORD_DEFS[kind].fields as FieldSpec[];
  return fields.filter((f) => !f.hidden || (f.name === "project_id" && !opts.projectFixed))
    .map((f) => (f.name === "project_id" ? { ...f, hidden: false, type: "select" as const, source: "projects" as OptionSource } : f));
}

export async function ioOptions(tx: Tx, fields: FieldSpec[], ctx: { projectId?: string } = {}): Promise<OptionsMap> {
  const sources = fields.map((f) => f.source).filter((s): s is OptionSource => !!s);
  return sources.length ? loadOptions(tx, sources, ctx) : {};
}

const enumOptions = (f: FieldSpec, t: T) => (f.options ?? []).map((v) => ({ value: v, label: f.enumKey ? safeT(t, `enums.${f.enumKey}.${v}`, v) : v }));
function safeT(t: T, key: string, fallback: string): string {
  try { const s = t(key); return s && s !== key ? s : fallback; } catch { return fallback; }
}
export const fieldLabel = (f: FieldSpec, t: T) => safeT(t, `fields.${f.name}`, f.name);

/** Pour l'association automatique : nom technique, libellé affiché, et pour les références « projet », « code projet »… */
export function ioMatchFields(fields: FieldSpec[], t: T): IoField[] {
  return fields.map((f) => ({ name: f.name, labels: [fieldLabel(f, t), ...(f.name === "project_id" ? ["Projet", "Code projet", "Project"] : [])] }));
}

/* ------------------------------------------------------------------ Export */

const columnsCache = new Map<string, Set<string>>();
async function tableColumns(tx: Tx, table: string): Promise<Set<string>> {
  const hit = columnsCache.get(table);
  if (hit) return hit;
  const rows = await tx`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table}`;
  const set = new Set(rows.map((r) => String(r.column_name)));
  columnsCache.set(table, set);
  return set;
}

/** Lignes visibles par l'utilisateur (RLS), non archivées, éventuellement limitées à un projet. `limit` lignes au plus (défaut 5 000), `truncated` sinon. */
export async function exportData(tx: Tx, kind: IoKind, t: T, filter: { projectId?: string; archived?: boolean; limit?: number } = {}) {
  const limit = filter.limit ?? MAX_ROWS;
  const def = RECORD_DEFS[kind];
  const fields = ioFields(kind);
  const cols = await tableColumns(tx, def.table);
  const byProject = filter.projectId && cols.has("project_id");
  const rows = await tx`SELECT * FROM ${tx(def.table)}
    WHERE true ${byProject ? tx`AND project_id = ${filter.projectId!}` : tx``}
      ${cols.has("archived_at") && !filter.archived ? tx`AND archived_at IS NULL` : tx``}
    ORDER BY ${cols.has("created_at") ? tx`created_at DESC` : tx`id`} LIMIT ${limit + 1}`;
  const truncated = rows.length > limit;
  if (truncated) rows.pop();
  const options = await ioOptions(tx, fields, { projectId: filter.projectId });
  const labelOf = (f: FieldSpec, v: unknown): string | number | null => {
    if (v === null || v === undefined || v === "") return null;
    if (Array.isArray(v)) return v.map((x) => (f.options ? enumOptions(f, t).find((o) => o.value === x)?.label ?? String(x) : String(x))).join("; ");
    if (v instanceof Date) return f.type === "datetime-local" ? v.toISOString().slice(0, 16).replace("T", " ") : v.toISOString().slice(0, 10);
    if (f.type === "checkbox") return v ? t("common.yes") : t("common.no");
    if (f.source) return options[f.source]?.find((o) => o.value === String(v))?.label ?? String(v);
    if (f.options) return enumOptions(f, t).find((o) => o.value === String(v))?.label ?? String(v);
    if (f.type === "number" && /^-?\d+(\.\d+)?$/.test(String(v))) return Number(v);
    return String(v);
  };
  return {
    fields,
    header: fields.map((f) => fieldLabel(f, t)),
    rows: rows.map((r) => fields.map((f) => labelOf(f, (r as Record<string, unknown>)[f.name]))),
    truncated,
  };
}

/** Feuille d'aide du modèle : pour chaque colonne, obligatoire ou non, et les valeurs admises. */
export function templateHelp(fields: FieldSpec[], options: OptionsMap, t: T): (string | null)[][] {
  return fields.map((f) => {
    const allowed = f.options ? enumOptions(f, t).map((o) => o.label).join(" ; ")
      : f.source ? (options[f.source] ?? []).slice(0, 40).map((o) => o.label).join(" ; ") + ((options[f.source]?.length ?? 0) > 40 ? " ; …" : "")
        : f.type === "date" ? "AAAA-MM-JJ ou JJ/MM/AAAA" : f.type === "number" ? "nombre (1234,56)" : f.type === "checkbox" ? "oui / non"
          : f.type === "multiselect" || f.type === "tags" ? "valeurs séparées par ;" : null;
    return [fieldLabel(f, t), f.required ? t("common.yes") : t("common.no"), allowed];
  });
}

/* ------------------------------------------------------------------ Import */

export type RowCheck = { line: number; values: Record<string, string | string[] | null>; errors: { field: string; code: string }[] };

/**
 * Convertit une ligne du fichier en valeurs de formulaire (chaînes), exactement comme le formulaire les enverrait.
 * Les erreurs de lecture (date, nombre, valeur hors liste, référence introuvable) sont signalées par champ.
 */
export function rowToValues(fields: FieldSpec[], cells: unknown[], mapping: Record<string, number>, options: OptionsMap, t: T, line: number): RowCheck {
  const values: RowCheck["values"] = {};
  const errors: RowCheck["errors"] = [];
  for (const f of fields) {
    const col = mapping[f.name];
    const raw = col === undefined ? null : cells[col];
    const empty = raw === null || raw === undefined || String(raw).trim() === "";
    if (empty) { values[f.name] = f.type === "multiselect" ? [] : null; continue; }
    switch (f.type) {
      case "number": {
        const n = parseNumber(raw);
        if (n === null || Number.isNaN(n)) { errors.push({ field: f.name, code: "number" }); values[f.name] = null; } else values[f.name] = String(n);
        break;
      }
      case "date": case "datetime-local": {
        const d = parseDate(raw);
        if (!d) { errors.push({ field: f.name, code: "date" }); values[f.name] = null; } else values[f.name] = d;
        break;
      }
      case "checkbox": {
        const b = parseBool(raw);
        if (b === null) errors.push({ field: f.name, code: "bool" });
        values[f.name] = b ? "on" : null;
        break;
      }
      case "multiselect": {
        const list = parseList(raw).map((x) => matchOption(x, enumOptions(f, t)));
        if (list.some((x) => x === null)) errors.push({ field: f.name, code: "option" });
        values[f.name] = list.filter((x): x is string => !!x);
        break;
      }
      case "tags":
        values[f.name] = parseList(raw).join(", ");
        break;
      case "select": {
        const v = f.source ? matchReference(raw, options[f.source] ?? []) : matchOption(raw, enumOptions(f, t));
        if (!v) errors.push({ field: f.name, code: f.source ? "reference" : "option" });
        values[f.name] = v;
        break;
      }
      default:
        values[f.name] = String(raw instanceof Date ? raw.toISOString().slice(0, 10) : raw).trim();
    }
  }
  return { line, values, errors };
}

export function valuesToForm(values: RowCheck["values"], extra: Record<string, string> = {}): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) {
    if (Array.isArray(v)) v.forEach((x) => fd.append(k, x));
    else if (v !== null) fd.set(k, v);
  }
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

/** Droits de la barre « Fichiers » pour un rôle : export (lecture), import (écriture du type), dépôt (K'Inbox). */
export function dataAccess(role: Role | null | undefined, kind: IoKind) {
  return {
    canExport: can(role, IO_KINDS[kind].view),
    canImport: IO_KINDS[kind].importable && can(role, RECORD_DEFS[kind].capability),
    canDeposit: can(role, "inbox.use"),
  };
}
