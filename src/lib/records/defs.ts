/**
 * Définitions déclaratives des enregistrements simples (schéma Zod + champs de formulaire).
 * Partagé client/serveur : aucun secret. Le serveur applique en plus capacité + RLS.
 */
import { z } from "zod";
import type { Capability } from "@/lib/auth/permissions";
import {
  ACTION_STATUSES, ACTIVITY_KINDS, CONFORMITY, COST_CATEGORIES, ELIGIBILITY, LOCATION_KINDS, MILESTONE_STATUSES, OPP_SOURCES, ORG_KINDS,
  PROJECT_ROLES, PROJECT_TYPES, QUOTE_STATUSES, RESERVATION_STATUSES, RFQ_STATUSES, RFQ_SUPPLIER_STATUSES, RISK_STATUSES,
} from "@/lib/domain/enums";

const txt = (max = 300) => z.string().trim().max(max).nullish().transform((v) => v || null);
const req = (max = 300) => z.string().trim().min(1).max(max);
const id = z.uuid().nullish().transform((v) => v || null);
const reqId = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().transform((v) => v || null);
const country = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullish().or(z.literal("")).transform((v) => v || null);
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const tags = z.array(z.string().trim().min(1).max(60)).max(30).default([]);
const intRange = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const url = z.url().max(500).nullish().or(z.literal("")).transform((v) => v || null);
const email = z.email().max(320).nullish().or(z.literal("")).transform((v) => v || null);
/** Décimal saisi en FR ou EN (« 1 234,50 ») → chaîne normalisée ; jamais de float. */
const decInput = z.preprocess((v) => (typeof v === "string" ? v.replace(/[\s\u00a0\u202f]/g, "").replace(",", ".") : v), z.string().regex(/^-?\d{1,14}(\.\d{1,8})?$/));
const dec = decInput;
const decOpt = z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), decInput.nullable());
const pct = z.preprocess((v) => (typeof v === "string" ? v.replace(",", ".").trim() : v), z.coerce.number().min(0).max(100)).transform(String);
const time = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).nullish().transform((v) => v || null);
const lineNo = z.coerce.number().int().min(1).max(100000).nullish().transform((v) => v ?? null);

export type FieldType = "text" | "textarea" | "email" | "url" | "date" | "time" | "number" | "select" | "multiselect" | "checkbox" | "tags";
export type OptionSource = "users" | "organizations" | "sites" | "entities" | "projects" | "milestones";

export interface FieldSpec {
  name: string;
  type: FieldType;
  required?: boolean;
  /** Valeurs statiques ; libellés i18n `enums.<enumKey>.<valeur>` */
  options?: readonly string[];
  enumKey?: string;
  /** Options dynamiques fournies par la page */
  source?: OptionSource;
  full?: boolean;
  min?: number;
  max?: number;
  defaultValue?: string;
  /** Champ masqué (contexte) */
  hidden?: boolean;
}

export interface RecordDef {
  table: string;
  capability: Capability;
  schema: z.ZodType<Record<string, unknown>>;
  fields: FieldSpec[];
  /** Chemins à revalider après écriture (":project" remplacé par l'id du projet) */
  revalidate: string[];
}

const projectId: FieldSpec = { name: "project_id", type: "text", hidden: true, required: true };
const oppId: FieldSpec = { name: "opportunity_id", type: "text", hidden: true, required: true };
const hiddenId = (name: string): FieldSpec => ({ name, type: "text", hidden: true, required: true });
const BUSINESS_PATHS = ["/business", "/business/:opportunity", "/today"];

export const RECORD_DEFS = {
  organization: {
    table: "organizations",
    capability: "resources.edit",
    schema: z.object({
      name: req(300), kinds: z.array(z.enum(ORG_KINDS)).default([]), country, city: txt(120), address: txt(500),
      website: url, email, phone: txt(60), tax_id: txt(100), notes: txt(5000), tags,
    }),
    fields: [
      { name: "name", type: "text", required: true, full: true },
      { name: "kinds", type: "multiselect", options: ORG_KINDS, enumKey: "orgKind", full: true },
      { name: "country", type: "text", max: 2 }, { name: "city", type: "text" },
      { name: "address", type: "textarea", full: true },
      { name: "email", type: "email" }, { name: "phone", type: "text" },
      { name: "website", type: "url" }, { name: "tax_id", type: "text" },
      { name: "tags", type: "tags", full: true }, { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["/resources"],
  },
  contact: {
    table: "contacts",
    capability: "resources.edit",
    schema: z.object({
      first_name: txt(120), last_name: req(200), organization_id: id, job_title: txt(200), email, phone: txt(60),
      roles: tags, notes: txt(5000),
    }),
    fields: [
      { name: "first_name", type: "text" }, { name: "last_name", type: "text", required: true },
      { name: "organization_id", type: "select", source: "organizations", full: true },
      { name: "job_title", type: "text", full: true },
      { name: "email", type: "email" }, { name: "phone", type: "text" },
      { name: "roles", type: "tags", full: true }, { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["/resources"],
  },
  site: {
    table: "sites",
    capability: "resources.edit",
    schema: z.object({ name: req(300), organization_id: id, country, city: txt(120), address: txt(500), notes: txt(5000) }),
    fields: [
      { name: "name", type: "text", required: true, full: true },
      { name: "organization_id", type: "select", source: "organizations", full: true },
      { name: "country", type: "text", max: 2 }, { name: "city", type: "text" },
      { name: "address", type: "textarea", full: true }, { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["/resources"],
  },
  location: {
    table: "locations",
    capability: "resources.edit",
    schema: z.object({ site_id: reqId, parent_id: id, kind: z.enum(LOCATION_KINDS), name: req(200), code: txt(50) }),
    fields: [
      { name: "site_id", type: "text", hidden: true, required: true },
      { name: "kind", type: "select", options: LOCATION_KINDS, enumKey: "locationKind", required: true },
      { name: "name", type: "text", required: true }, { name: "code", type: "text" },
    ],
    revalidate: ["/resources"],
  },
  project: {
    table: "projects",
    capability: "projects.create",
    schema: z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_.-]{1,39}$/).nullish().or(z.literal("")).transform((v) => v || null),
      title: req(300), legal_entity_id: reqId, client_org_id: id, project_type: z.enum(PROJECT_TYPES), country,
      manager_id: id, start_date: date, end_date: date, currency: currency.nullish().or(z.literal("")).transform((v) => v || null),
      contract_ref: txt(200), description: txt(10000), apply_template: z.boolean().default(false),
    }).refine((d) => !d.start_date || !d.end_date || d.end_date >= d.start_date, { path: ["end_date"], message: "end < start" }),
    fields: [
      { name: "title", type: "text", required: true, full: true },
      { name: "legal_entity_id", type: "select", source: "entities", required: true },
      { name: "project_type", type: "select", options: PROJECT_TYPES, enumKey: "projectType", required: true },
      { name: "client_org_id", type: "select", source: "organizations", full: true },
      { name: "code", type: "text", max: 40 }, { name: "country", type: "text", max: 2 },
      { name: "manager_id", type: "select", source: "users" }, { name: "currency", type: "text", max: 3 },
      { name: "start_date", type: "date" }, { name: "end_date", type: "date" },
      { name: "contract_ref", type: "text", full: true },
      { name: "description", type: "textarea", full: true },
      { name: "apply_template", type: "checkbox", full: true },
    ],
    revalidate: ["/projects", "/projects/:id", "/today"],
  },
  activity: {
    table: "activities",
    capability: "projects.view",
    schema: z.object({
      project_id: reqId, kind: z.enum(ACTIVITY_KINDS), occurred_on: date.transform((v) => v ?? new Date().toISOString().slice(0, 10)),
      title: txt(300), body: req(20000), site_id: id, decided_by: txt(200),
    }),
    fields: [
      projectId,
      { name: "kind", type: "select", options: ACTIVITY_KINDS, enumKey: "activityKind", required: true, defaultValue: "note" },
      { name: "occurred_on", type: "date" },
      { name: "title", type: "text", full: true },
      { name: "body", type: "textarea", required: true, full: true },
      { name: "site_id", type: "select", source: "sites" }, { name: "decided_by", type: "text" },
    ],
    revalidate: ["/projects/:project", "/today"],
  },
  milestone: {
    table: "milestones",
    capability: "projects.view",
    schema: z.object({
      project_id: reqId, title: req(300), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), status: z.enum(MILESTONE_STATUSES),
      owner_id: id, depends_on: id, achieved_on: date, external_url: url,
    }),
    fields: [
      projectId,
      { name: "title", type: "text", required: true, full: true },
      { name: "due_date", type: "date", required: true },
      { name: "status", type: "select", options: MILESTONE_STATUSES, enumKey: "milestoneStatus", required: true, defaultValue: "prevu" },
      { name: "owner_id", type: "select", source: "users" }, { name: "depends_on", type: "select", source: "milestones" },
      { name: "achieved_on", type: "date" }, { name: "external_url", type: "url" },
    ],
    revalidate: ["/projects/:project", "/today"],
  },
  action: {
    table: "actions",
    capability: "projects.view",
    schema: z.object({
      project_id: id, title: req(300), description: txt(5000), owner_id: id, due_date: date,
      priority: intRange(1, 4), status: z.enum(ACTION_STATUSES), blocked_reason: txt(1000), source_activity_id: id, external_url: url,
    }),
    fields: [
      { name: "project_id", type: "select", source: "projects", full: true },
      { name: "title", type: "text", required: true, full: true },
      { name: "owner_id", type: "select", source: "users" }, { name: "due_date", type: "date" },
      { name: "priority", type: "select", options: ["1", "2", "3", "4"], enumKey: "priority", required: true, defaultValue: "2" },
      { name: "status", type: "select", options: ACTION_STATUSES, enumKey: "actionStatus", required: true, defaultValue: "a_faire" },
      { name: "blocked_reason", type: "text", full: true },
      { name: "description", type: "textarea", full: true }, { name: "external_url", type: "url", full: true },
      { name: "source_activity_id", type: "text", hidden: true },
    ],
    revalidate: ["/projects/:project", "/today"],
  },
  risk: {
    table: "risks",
    capability: "projects.view",
    schema: z.object({
      project_id: reqId, title: req(300), description: txt(5000), probability: intRange(1, 5), impact: intRange(1, 5),
      owner_id: id, mitigation: txt(5000), due_date: date, status: z.enum(RISK_STATUSES),
    }),
    fields: [
      projectId,
      { name: "title", type: "text", required: true, full: true },
      { name: "probability", type: "select", options: ["1", "2", "3", "4", "5"], enumKey: "scale", required: true, defaultValue: "3" },
      { name: "impact", type: "select", options: ["1", "2", "3", "4", "5"], enumKey: "scale", required: true, defaultValue: "3" },
      { name: "owner_id", type: "select", source: "users" }, { name: "due_date", type: "date" },
      { name: "status", type: "select", options: RISK_STATUSES, enumKey: "riskStatus", required: true, defaultValue: "ouvert" },
      { name: "description", type: "textarea", full: true }, { name: "mitigation", type: "textarea", full: true },
    ],
    revalidate: ["/projects/:project", "/today"],
  },
  reservation: {
    table: "reservations",
    capability: "projects.view",
    schema: z.object({
      project_id: reqId, title: req(300), location_text: txt(300), site_id: id, is_blocking: z.boolean(),
      action_required: txt(2000), evidence: txt(2000), status: z.enum(RESERVATION_STATUSES), lift_evidence: txt(2000),
    }),
    fields: [
      projectId,
      { name: "title", type: "text", required: true, full: true },
      { name: "site_id", type: "select", source: "sites" }, { name: "location_text", type: "text" },
      { name: "is_blocking", type: "checkbox", full: true },
      { name: "action_required", type: "textarea", full: true }, { name: "evidence", type: "textarea", full: true },
      { name: "status", type: "select", options: RESERVATION_STATUSES, enumKey: "reservationStatus", required: true, defaultValue: "ouverte" },
      { name: "lift_evidence", type: "textarea", full: true },
    ],
    revalidate: ["/projects/:project", "/today"],
  },
  projectMember: {
    table: "project_members",
    capability: "projects.view",
    schema: z.object({ project_id: reqId, user_id: reqId, project_role: z.enum(PROJECT_ROLES) }),
    fields: [
      projectId,
      { name: "user_id", type: "select", source: "users", required: true },
      { name: "project_role", type: "select", options: PROJECT_ROLES, enumKey: "projectRole", required: true, defaultValue: "membre" },
    ],
    revalidate: ["/projects/:project"],
  },
  // ---------------------------------------------------------------- Business (lot 2)
  opportunity: {
    table: "opportunities",
    capability: "business.edit",
    schema: z.object({
      title: req(300), legal_entity_id: reqId, client_org_id: id, project_type: z.enum(PROJECT_TYPES), source: z.enum(OPP_SOURCES),
      country, owner_id: id, currency: currency.nullish().or(z.literal("")).transform((v) => v || null),
      estimated_amount: decOpt, probability: z.coerce.number().int().min(0).max(100).nullish().transform((v) => v ?? null),
      expected_decision_date: date, next_action: txt(500), next_action_date: date, description: txt(10000),
    }),
    fields: [
      { name: "title", type: "text", required: true, full: true },
      { name: "legal_entity_id", type: "select", source: "entities", required: true },
      { name: "client_org_id", type: "select", source: "organizations" },
      { name: "project_type", type: "select", options: PROJECT_TYPES, enumKey: "projectType", required: true, defaultValue: "installation" },
      { name: "source", type: "select", options: OPP_SOURCES, enumKey: "oppSource", required: true, defaultValue: "direct" },
      { name: "country", type: "text", max: 2 }, { name: "owner_id", type: "select", source: "users" },
      { name: "estimated_amount", type: "text" }, { name: "currency", type: "text", max: 3 },
      { name: "probability", type: "number", min: 0, max: 100 }, { name: "expected_decision_date", type: "date" },
      { name: "next_action", type: "text", full: true }, { name: "next_action_date", type: "date" },
      { name: "description", type: "textarea", full: true },
    ],
    revalidate: ["/business", "/business/:id", "/today"],
  },
  tender: {
    table: "tenders",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, reference: txt(200), source_url: url, buyer_org_id: id, country, object: req(2000), funding: txt(500),
      criteria: txt(5000), deadline_date: date, deadline_time: time, documents_note: txt(5000),
      eligibility: z.enum(ELIGIBILITY), eligibility_notes: txt(5000),
    }),
    fields: [
      oppId,
      { name: "object", type: "textarea", required: true, full: true },
      { name: "reference", type: "text" }, { name: "buyer_org_id", type: "select", source: "organizations" },
      { name: "source_url", type: "url", full: true },
      { name: "country", type: "text", max: 2 }, { name: "funding", type: "text" },
      { name: "deadline_date", type: "date" }, { name: "deadline_time", type: "time" },
      { name: "criteria", type: "textarea", full: true }, { name: "documents_note", type: "textarea", full: true },
      { name: "eligibility", type: "select", options: ELIGIBILITY, enumKey: "eligibility", required: true, defaultValue: "a_analyser" },
      { name: "eligibility_notes", type: "textarea", full: true },
    ],
    revalidate: BUSINESS_PATHS,
  },
  rfq: {
    table: "rfqs",
    capability: "business.edit",
    schema: z.object({ opportunity_id: reqId, title: req(300), lot: txt(200), due_date: date, status: z.enum(RFQ_STATUSES), notes: txt(5000) }),
    fields: [
      oppId,
      { name: "title", type: "text", required: true, full: true }, { name: "lot", type: "text" }, { name: "due_date", type: "date" },
      { name: "status", type: "select", options: RFQ_STATUSES, enumKey: "rfqStatus", required: true, defaultValue: "brouillon" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: BUSINESS_PATHS,
  },
  requirement: {
    table: "requirements",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, rfq_id: reqId, line_no: lineNo, reference: txt(200), designation: req(1000), quantity: dec, unit: txt(30), specs: txt(5000),
    }),
    fields: [
      oppId, hiddenId("rfq_id"),
      { name: "designation", type: "text", required: true, full: true },
      { name: "reference", type: "text" }, { name: "line_no", type: "number", min: 1 },
      { name: "quantity", type: "text", required: true, defaultValue: "1" }, { name: "unit", type: "text" },
      { name: "specs", type: "textarea", full: true },
    ],
    revalidate: BUSINESS_PATHS,
  },
  rfqSupplier: {
    table: "rfq_suppliers",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, rfq_id: reqId, supplier_org_id: reqId, status: z.enum(RFQ_SUPPLIER_STATUSES), sent_on: date, last_reminder_on: date, notes: txt(2000),
    }),
    fields: [
      oppId, hiddenId("rfq_id"),
      { name: "supplier_org_id", type: "select", source: "organizations", required: true, full: true },
      { name: "status", type: "select", options: RFQ_SUPPLIER_STATUSES, enumKey: "rfqSupplierStatus", required: true, defaultValue: "a_envoyer" },
      { name: "sent_on", type: "date" }, { name: "last_reminder_on", type: "date" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: BUSINESS_PATHS,
  },
  supplierQuote: {
    table: "supplier_quotes",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, rfq_id: reqId, supplier_org_id: reqId, reference: txt(200), quote_date: date, valid_until: date,
      currency, fx_rate: dec, fx_date: date, fx_source: txt(200), incoterm: txt(50), payment_terms: txt(500),
      delivery_weeks: decOpt, warranty_months: z.coerce.number().int().min(0).max(240).nullish().transform((v) => v ?? null),
      training_included: z.boolean(), after_sales: txt(1000), freight_amount: dec, customs_rate_pct: dec,
      conformity: z.enum(CONFORMITY), conformity_notes: txt(5000), is_variant: z.boolean(), variant_label: txt(200),
      status: z.enum(QUOTE_STATUSES), notes: txt(5000),
    }),
    fields: [
      oppId, hiddenId("rfq_id"),
      { name: "supplier_org_id", type: "select", source: "organizations", required: true, full: true },
      { name: "reference", type: "text" }, { name: "quote_date", type: "date" },
      { name: "valid_until", type: "date" }, { name: "currency", type: "text", max: 3, required: true },
      { name: "fx_rate", type: "text", required: true, defaultValue: "1" }, { name: "fx_date", type: "date" },
      { name: "fx_source", type: "text", full: true },
      { name: "incoterm", type: "text" }, { name: "payment_terms", type: "text" },
      { name: "delivery_weeks", type: "text" }, { name: "warranty_months", type: "number", min: 0 },
      { name: "training_included", type: "checkbox" }, { name: "after_sales", type: "text" },
      { name: "freight_amount", type: "text", defaultValue: "0" }, { name: "customs_rate_pct", type: "text", defaultValue: "0" },
      { name: "conformity", type: "select", options: CONFORMITY, enumKey: "conformity", required: true, defaultValue: "a_verifier" },
      { name: "status", type: "select", options: QUOTE_STATUSES, enumKey: "quoteStatus", required: true, defaultValue: "recu" },
      { name: "conformity_notes", type: "textarea", full: true },
      { name: "is_variant", type: "checkbox" }, { name: "variant_label", type: "text" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: BUSINESS_PATHS,
  },
  quoteLine: {
    table: "quote_lines",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, quote_id: reqId, line_no: lineNo, reference: txt(200), designation: req(1000), quantity: dec, unit: txt(30),
      unit_price: dec, discount_pct: pct, tax_rate_pct: pct, is_option: z.boolean(), is_accessory: z.boolean(),
    }),
    fields: [
      oppId, hiddenId("quote_id"),
      { name: "designation", type: "text", required: true, full: true },
      { name: "reference", type: "text" }, { name: "line_no", type: "number", min: 1 },
      { name: "quantity", type: "text", required: true, defaultValue: "1" }, { name: "unit", type: "text" },
      { name: "unit_price", type: "text", required: true }, { name: "discount_pct", type: "text", defaultValue: "0" },
      { name: "tax_rate_pct", type: "text", defaultValue: "0" },
      { name: "is_option", type: "checkbox" }, { name: "is_accessory", type: "checkbox" },
    ],
    revalidate: BUSINESS_PATHS,
  },
  proposalVersion: {
    table: "proposal_versions",
    capability: "business.edit",
    schema: z.object({ opportunity_id: reqId, title: req(300), currency, validity_date: date, notes: txt(10000) }),
    fields: [
      oppId,
      { name: "title", type: "text", required: true, full: true },
      { name: "currency", type: "text", max: 3, required: true }, { name: "validity_date", type: "date" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: BUSINESS_PATHS,
  },
  proposalLine: {
    table: "proposal_lines",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, version_id: reqId, line_no: lineNo, category: z.enum(COST_CATEGORIES), label: req(1000), quantity: dec,
      unit_cost: dec, cost_currency: currency, fx_rate: dec, margin_pct: dec,
    }),
    fields: [
      oppId, hiddenId("version_id"),
      { name: "category", type: "select", options: COST_CATEGORIES, enumKey: "costCategory", required: true, defaultValue: "achat" },
      { name: "line_no", type: "number", min: 1 },
      { name: "label", type: "text", required: true, full: true },
      { name: "quantity", type: "text", required: true, defaultValue: "1" }, { name: "unit_cost", type: "text", required: true },
      { name: "cost_currency", type: "text", max: 3, required: true }, { name: "fx_rate", type: "text", required: true, defaultValue: "1" },
      { name: "margin_pct", type: "text", required: true, defaultValue: "0" },
    ],
    revalidate: BUSINESS_PATHS,
  },
} satisfies Record<string, RecordDef>;

export type RecordKind = keyof typeof RECORD_DEFS;
export const RECORD_KINDS = Object.keys(RECORD_DEFS) as RecordKind[];

/** Convertit un FormData en objet selon les champs déclarés (tableaux, cases, vides). */
export function formDataToRecord(fields: FieldSpec[], form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === "multiselect") out[f.name] = form.getAll(f.name).map(String).filter(Boolean);
    else if (f.type === "tags") out[f.name] = String(form.get(f.name) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (f.type === "checkbox") out[f.name] = form.get(f.name) === "on";
    else {
      const v = form.get(f.name);
      out[f.name] = typeof v === "string" && v.trim() !== "" ? v.trim() : null;
    }
  }
  return out;
}
