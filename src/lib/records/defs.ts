/**
 * Définitions déclaratives des enregistrements simples (schéma Zod + champs de formulaire).
 * Partagé client/serveur : aucun secret. Le serveur applique en plus capacité + RLS.
 */
import { detectLinkProvider } from "@/lib/domain/inbox";
import { z } from "zod";
import type { Capability } from "@/lib/auth/permissions";
import { CRITICALITIES, EQUIPMENT_STATUSES, INTERVENTION_RESULTS, INTERVENTION_TYPES, STOCK_KINDS } from "@/lib/domain/biomedical";
import { BUDGET_CATEGORIES, EXPENSE_CATEGORIES, PAYMENT_METHODS } from "@/lib/domain/finance";
import {
  ACCESSORY_STATUSES, CALIBRATION_RESULTS, COST_CATEGORIES, COST_NATURES, MODEL_DOC_TYPES, PROTOCOL_ITEM_KINDS, TOOL_KINDS, TOOL_STATUSES, WO_PRIORITIES,
} from "@/lib/domain/gmao";
import { HR_ABSENCE_KINDS, HR_CONTRACT_TYPES, HR_MISSION_STATUSES } from "@/lib/domain/hr";
import { INCOTERMS, QUOTE_CONFORMITY, RFQ_STATUSES, RFQ_SUPPLIER_STATUSES, TENDER_STATUSES } from "@/lib/domain/business";
import { COMPLIANCE_CATEGORIES, COMPLIANCE_STATUSES } from "@/lib/domain/tender";
import {
  ACTION_STATUSES, ACTIVITY_KINDS, LOCATION_KINDS, MILESTONE_STATUSES, ORG_KINDS, PROJECT_ROLES, PROJECT_TYPES,
  RESERVATION_STATUSES, RISK_STATUSES,
} from "@/lib/domain/enums";

const txt = (max = 300) => z.string().trim().max(max).nullish().transform((v) => v || null);
const req = (max = 300) => z.string().trim().min(1).max(max);
const id = z.uuid().nullish().transform((v) => v || null);
const reqId = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().transform((v) => v || null);
const country = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullish().or(z.literal("")).transform((v) => v || null);
export const ACQUISITION_BASES = ["commande_ht", "cout_complet", "manuel"] as const;
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const tags = z.array(z.string().trim().min(1).max(60)).max(30).default([]);
const intRange = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const url = z.url().max(500).nullish().or(z.literal("")).transform((v) => v || null);
const decStr = z.string().trim().transform((v) => v.replace(/\s/g, "").replace(",", "."));
const dec = (min = 0) => decStr.pipe(z.string().regex(/^-?\d+(\.\d+)?$/)).refine((v: string) => Number(v) >= min);
const optDec = (min = 0) => dec(min).nullish().or(z.literal("")).transform((v) => v || null);
const pct = decStr.pipe(z.string().regex(/^\d+(\.\d+)?$/)).refine((v: string) => Number(v) <= 100).nullish().transform((v) => v ?? "0");
const optInt = z.coerce.number().int().min(0).nullish().or(z.literal("")).transform((v) => (v === "" || v === null || v === undefined ? null : v));
const signedDec = decStr.pipe(z.string().regex(/^-?\d+(\.\d+)?$/));
const reqDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const monthStart = z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/).nullish().or(z.literal("")).transform((v) => (v ? `${v.slice(0, 7)}-01` : null));
const email = z.email().max(320).nullish().or(z.literal("")).transform((v) => v || null);

export type FieldType = "text" | "textarea" | "email" | "url" | "date" | "datetime-local" | "number" | "select" | "multiselect" | "checkbox" | "tags";
export type OptionSource = "users" | "organizations" | "sites" | "entities" | "projects" | "milestones" | "suppliers" | "contacts" | "opportunities" | "rfqs" | "pos" | "bankAccounts" | "locations" | "equipment" | "parts"
  | "technicians" | "protocols" | "tools" | "hrPeople" | "poLines" | "employees" | "externals";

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
  /** Aide sous le champ (clé i18n) */
  hint?: string;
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
      code: z.string().trim().max(100).nullish().or(z.literal("")).transform((v) => v || null), // code libre (casse, espaces, accents) — décision 2026-12-07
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
      owner_id: id, mitigation: txt(5000), due_date: date, status: z.enum(RISK_STATUSES), source_activity_id: id,
    }),
    fields: [
      projectId,
      { name: "title", type: "text", required: true, full: true },
      { name: "probability", type: "select", options: ["1", "2", "3", "4", "5"], enumKey: "scale", required: true, defaultValue: "3" },
      { name: "impact", type: "select", options: ["1", "2", "3", "4", "5"], enumKey: "scale", required: true, defaultValue: "3" },
      { name: "owner_id", type: "select", source: "users" }, { name: "due_date", type: "date" },
      { name: "status", type: "select", options: RISK_STATUSES, enumKey: "riskStatus", required: true, defaultValue: "ouvert" },
      { name: "description", type: "textarea", full: true }, { name: "mitigation", type: "textarea", full: true },
      { name: "source_activity_id", type: "text", hidden: true },
    ],
    revalidate: ["/projects/:project", "/today"],
  },
  reservation: {
    table: "reservations",
    capability: "projects.view",
    schema: z.object({
      project_id: reqId, intervention_id: id, equipment_id: id, title: req(300), location_text: txt(300), site_id: id, is_blocking: z.boolean(),
      action_required: txt(2000), evidence: txt(2000), status: z.enum(RESERVATION_STATUSES), lift_evidence: txt(2000),
    }),
    fields: [
      projectId,
      { name: "intervention_id", type: "text", hidden: true },
      { name: "title", type: "text", required: true, full: true },
      { name: "equipment_id", type: "select", source: "equipment", full: true },
      { name: "site_id", type: "select", source: "sites" }, { name: "location_text", type: "text" },
      { name: "is_blocking", type: "checkbox", full: true },
      { name: "action_required", type: "textarea", full: true }, { name: "evidence", type: "textarea", full: true },
      { name: "status", type: "select", options: RESERVATION_STATUSES, enumKey: "reservationStatus", required: true, defaultValue: "ouverte" },
      { name: "lift_evidence", type: "textarea", full: true },
    ],
    revalidate: ["/projects/:project", "/today"],
  },
  externalLink: {
    table: "external_links",
    capability: "projects.view",
    schema: z.object({
      project_id: reqId, url: z.url({ protocol: /^https$/ }).max(2000), title: req(300), notes: txt(2000),
    }).transform((d) => ({ ...d, provider: detectLinkProvider(d.url) })),
    fields: [
      projectId,
      { name: "url", type: "text", required: true, full: true },
      { name: "title", type: "text", required: true, full: true },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["/projects/:project"],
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
  opportunity: {
    table: "opportunities",
    capability: "business.edit",
    schema: z.object({
      title: req(300), legal_entity_id: reqId, client_org_id: id, country, project_type: z.enum(PROJECT_TYPES),
      owner_id: id, currency, estimated_amount: optDec(), probability: z.coerce.number().int().min(0).max(100).nullish().or(z.literal("")).transform((v) => (v === "" ? null : v ?? null)),
      funding: txt(300), source_url: url, deadline: date, next_action: txt(300), next_action_date: date, description: txt(10000),
      go_decision: z.enum(["go", "nogo"]).nullish().or(z.literal("")).transform((v) => v || null), go_rationale: txt(2000),
    }),
    fields: [
      { name: "title", type: "text", required: true, full: true },
      { name: "legal_entity_id", type: "select", source: "entities", required: true },
      { name: "project_type", type: "select", options: PROJECT_TYPES, enumKey: "projectType", required: true, defaultValue: "vente" },
      { name: "client_org_id", type: "select", source: "organizations", full: true },
      { name: "country", type: "text", max: 2 }, { name: "currency", type: "text", max: 3, required: true, defaultValue: "EUR" },
      { name: "estimated_amount", type: "text" }, { name: "probability", type: "number", min: 0, max: 100 },
      { name: "owner_id", type: "select", source: "users" }, { name: "deadline", type: "date" },
      { name: "funding", type: "text" }, { name: "source_url", type: "url" },
      { name: "next_action", type: "text" }, { name: "next_action_date", type: "date" },
      { name: "go_decision", type: "select", options: ["go", "nogo"], enumKey: "goDecision" }, { name: "go_rationale", type: "text" },
      { name: "description", type: "textarea", full: true },
    ],
    revalidate: ["layout:/business", "/today"],
  },
  tender: {
    table: "tenders",
    capability: "business.edit",
    schema: z.object({
      title: req(500), reference: txt(200), buyer_org_id: id, country, source_url: url, funding: txt(300),
      deadline: z.string().nullish().or(z.literal("")).transform((v) => (v ? new Date(v).toISOString() : null)),
      criteria: txt(10000), eligibility: txt(10000), status: z.enum(TENDER_STATUSES), opportunity_id: id,
    }),
    fields: [
      { name: "title", type: "text", required: true, full: true },
      { name: "reference", type: "text" }, { name: "status", type: "select", options: TENDER_STATUSES, enumKey: "tenderStatus", required: true, defaultValue: "veille" },
      { name: "buyer_org_id", type: "select", source: "organizations" }, { name: "country", type: "text", max: 2 },
      { name: "source_url", type: "url", full: true }, { name: "funding", type: "text" }, { name: "deadline", type: "datetime-local" },
      { name: "opportunity_id", type: "select", source: "opportunities", full: true },
      { name: "criteria", type: "textarea", full: true }, { name: "eligibility", type: "textarea", full: true },
    ],
    revalidate: ["layout:/business"],
  },
  requirement: {
    table: "requirements",
    capability: "business.edit",
    schema: z.object({ opportunity_id: reqId, lot: req(50), line_no: z.coerce.number().int().min(1), reference: txt(200), designation: req(1000), quantity: dec(0.0001), unit: req(30), specs: txt(5000) }),
    fields: [
      { name: "opportunity_id", type: "text", hidden: true, required: true },
      { name: "lot", type: "text", required: true, defaultValue: "1" }, { name: "line_no", type: "number", required: true, min: 1 },
      { name: "reference", type: "text" }, { name: "unit", type: "text", required: true, defaultValue: "u" },
      { name: "designation", type: "text", required: true, full: true }, { name: "quantity", type: "text", required: true, defaultValue: "1" },
      { name: "specs", type: "textarea", full: true },
    ],
    revalidate: ["layout:/business"],
  },
  complianceItem: {
    table: "tender_compliance",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, category: z.enum(COMPLIANCE_CATEGORIES), line_no: z.coerce.number().int().min(1), reference: txt(200), requirement: req(2000),
      response: txt(5000), status: z.enum(COMPLIANCE_STATUSES), eliminatory: z.boolean(), evidence: txt(500), owner_id: id, due_date: date,
    }),
    fields: [
      { name: "opportunity_id", type: "text", hidden: true, required: true },
      { name: "category", type: "select", options: COMPLIANCE_CATEGORIES, enumKey: "complianceCategory", required: true, defaultValue: "technique" },
      { name: "line_no", type: "number", required: true, min: 1 }, { name: "reference", type: "text" },
      { name: "status", type: "select", options: COMPLIANCE_STATUSES, enumKey: "complianceStatus", required: true, defaultValue: "a_verifier" },
      { name: "requirement", type: "textarea", required: true, full: true }, { name: "response", type: "textarea", full: true },
      { name: "evidence", type: "text", full: true }, { name: "owner_id", type: "select", source: "users" }, { name: "due_date", type: "date" },
      { name: "eliminatory", type: "checkbox", full: true },
    ],
    revalidate: ["layout:/business"],
  },
  rfq: {
    table: "rfqs",
    capability: "business.edit",
    schema: z.object({ opportunity_id: reqId, title: req(300), lot: txt(50), due_date: date, conditions: txt(5000), status: z.enum(RFQ_STATUSES) }),
    fields: [
      { name: "opportunity_id", type: "text", hidden: true, required: true },
      { name: "title", type: "text", required: true, full: true }, { name: "lot", type: "text" }, { name: "due_date", type: "date" },
      { name: "status", type: "select", options: RFQ_STATUSES, enumKey: "rfqStatus", required: true, defaultValue: "brouillon" },
      { name: "conditions", type: "textarea", full: true },
    ],
    revalidate: ["layout:/business"],
  },
  rfqSupplier: {
    table: "rfq_suppliers",
    capability: "business.edit",
    schema: z.object({ rfq_id: reqId, supplier_org_id: reqId, contact_id: id, status: z.enum(RFQ_SUPPLIER_STATUSES), sent_on: date, last_reminder_on: date, notes: txt(2000) }),
    fields: [
      { name: "rfq_id", type: "text", hidden: true, required: true },
      { name: "supplier_org_id", type: "select", source: "suppliers", required: true, full: true },
      { name: "contact_id", type: "select", source: "contacts", full: true },
      { name: "status", type: "select", options: RFQ_SUPPLIER_STATUSES, enumKey: "rfqSupplierStatus", required: true, defaultValue: "a_envoyer" },
      { name: "sent_on", type: "date" }, { name: "last_reminder_on", type: "date" }, { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/business"],
  },
  supplierQuote: {
    table: "supplier_quotes",
    capability: "business.edit",
    schema: z.object({
      opportunity_id: reqId, rfq_id: id, supplier_org_id: reqId, quote_ref: txt(200), quote_date: date, validity_date: date, currency,
      incoterm: z.enum(INCOTERMS).nullish().or(z.literal("")).transform((v) => v || null), payment_terms: txt(500), lead_time_days: optInt,
      warranty_months: optInt, training_included: z.boolean(), transport_included: z.boolean(), after_sales: txt(1000), conformity_notes: txt(5000),
      conformity: z.enum(QUOTE_CONFORMITY).nullish().or(z.literal("")).transform((v) => v || null), performance_notes: txt(5000),
      customs_included: z.boolean(), consumables_annual: optDec(), maintenance_annual: optDec(),
      status: z.enum(["brouillon", "valide"]),
    }),
    fields: [
      { name: "opportunity_id", type: "text", hidden: true, required: true },
      { name: "supplier_org_id", type: "select", source: "suppliers", required: true, full: true },
      { name: "rfq_id", type: "select", source: "rfqs" }, { name: "quote_ref", type: "text" },
      { name: "quote_date", type: "date" }, { name: "validity_date", type: "date" },
      { name: "currency", type: "text", max: 3, required: true, defaultValue: "EUR" },
      { name: "incoterm", type: "select", options: INCOTERMS, enumKey: "incoterm" },
      { name: "lead_time_days", type: "number", min: 0 }, { name: "warranty_months", type: "number", min: 0 },
      { name: "payment_terms", type: "text", full: true }, { name: "after_sales", type: "text", full: true },
      { name: "training_included", type: "checkbox" }, { name: "transport_included", type: "checkbox" }, { name: "customs_included", type: "checkbox" },
      { name: "consumables_annual", type: "text" }, { name: "maintenance_annual", type: "text" },
      { name: "status", type: "select", options: ["brouillon", "valide"], enumKey: "quoteStatus", required: true, defaultValue: "brouillon" },
      { name: "conformity", type: "select", options: QUOTE_CONFORMITY, enumKey: "quoteConformity" },
      { name: "conformity_notes", type: "textarea", full: true },
      { name: "performance_notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/business"],
  },
  quoteLine: {
    table: "quote_lines",
    capability: "business.edit",
    schema: z.object({
      quote_id: reqId, line_no: z.coerce.number().int().min(1), reference: txt(200), brand: txt(200), model: txt(200), designation: req(1000), quantity: dec(0.0001), unit: txt(30),
      unit_price: dec(0), discount_pct: pct, tax_pct: pct, is_option: z.boolean(), is_accessory: z.boolean(),
    }),
    fields: [
      { name: "quote_id", type: "text", hidden: true, required: true },
      { name: "line_no", type: "number", required: true, min: 1 }, { name: "reference", type: "text" },
      { name: "brand", type: "text" }, { name: "model", type: "text" },
      { name: "designation", type: "text", required: true, full: true },
      { name: "quantity", type: "text", required: true, defaultValue: "1" }, { name: "unit", type: "text" },
      { name: "unit_price", type: "text", required: true }, { name: "discount_pct", type: "text", defaultValue: "0" },
      { name: "tax_pct", type: "text", defaultValue: "0" },
      { name: "is_option", type: "checkbox" }, { name: "is_accessory", type: "checkbox" },
    ],
    revalidate: ["layout:/business"],
  },
  proposalLine: {
    table: "proposal_lines",
    capability: "business.edit",
    schema: z.object({
      version_id: reqId, line_no: z.coerce.number().int().min(1), designation: req(1000), quantity: dec(0.0001), unit: txt(30),
      unit_purchase: dec(0), purchase_currency: currency, fx_rate: dec(0.0000000001), freight_pct: pct, customs_pct: pct,
      margin_pct: decStr.pipe(z.string().regex(/^\d+(\.\d+)?$/)).refine((v: string) => Number(v) < 100),
    }),
    fields: [
      { name: "version_id", type: "text", hidden: true, required: true },
      { name: "line_no", type: "number", required: true, min: 1 }, { name: "unit", type: "text" },
      { name: "designation", type: "text", required: true, full: true },
      { name: "quantity", type: "text", required: true }, { name: "unit_purchase", type: "text", required: true },
      { name: "purchase_currency", type: "text", max: 3, required: true }, { name: "fx_rate", type: "text", required: true, defaultValue: "1" },
      { name: "freight_pct", type: "text", defaultValue: "0" }, { name: "customs_pct", type: "text", defaultValue: "0" },
      { name: "margin_pct", type: "text", required: true, defaultValue: "0" },
    ],
    revalidate: ["layout:/business"],
  },
  fxRate: {
    table: "fx_rates",
    capability: "projects.view",
    schema: z.object({ base_currency: currency, quote_currency: currency, rate: dec(0.0000000001), rate_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), source: req(200) })
      .refine((d) => d.base_currency !== d.quote_currency, { path: ["quote_currency"], message: "=" }),
    fields: [
      { name: "base_currency", type: "text", max: 3, required: true, defaultValue: "EUR" }, { name: "quote_currency", type: "text", max: 3, required: true },
      { name: "rate", type: "text", required: true }, { name: "rate_date", type: "date", required: true },
      { name: "source", type: "text", required: true, full: true },
    ],
    revalidate: ["layout:/business"],
  },
  proposalVersion: {
    table: "proposal_versions",
    capability: "business.edit",
    schema: z.object({
      currency, mobilisation_cost: optDec().transform((v) => v ?? "0"), personnel_cost: optDec().transform((v) => v ?? "0"),
      other_cost: optDec().transform((v) => v ?? "0"), risk_pct: pct, validity_days: optInt, notes: txt(5000), client_terms: txt(5000),
    }),
    fields: [
      { name: "currency", type: "text", max: 3, required: true }, { name: "validity_days", type: "number", min: 0 },
      { name: "mobilisation_cost", type: "text", defaultValue: "0" }, { name: "personnel_cost", type: "text", defaultValue: "0" },
      { name: "other_cost", type: "text", defaultValue: "0" }, { name: "risk_pct", type: "text", defaultValue: "0" },
      { name: "notes", type: "textarea", full: true }, { name: "client_terms", type: "textarea", full: true },
    ],
    revalidate: ["layout:/business"],
  },
  contract: {
    table: "contracts",
    capability: "finance.edit",
    schema: z.object({
      project_id: reqId, kind: z.enum(["contrat", "avenant"]), reference: req(200), title: txt(300), client_org_id: id, signed_on: date,
      currency, amount_ht: signedDec, notes: txt(5000),
    }).refine((d) => d.kind === "avenant" || Number(d.amount_ht) >= 0, { path: ["amount_ht"], message: "<0" }),
    fields: [
      projectId,
      { name: "kind", type: "select", options: ["contrat", "avenant"], enumKey: "contractKind", required: true, defaultValue: "contrat" },
      { name: "reference", type: "text", required: true }, { name: "title", type: "text", full: true },
      { name: "client_org_id", type: "select", source: "organizations", full: true }, { name: "signed_on", type: "date" },
      { name: "currency", type: "text", max: 3, required: true }, { name: "amount_ht", type: "text", required: true },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["/projects/:project", "layout:/finance"],
  },
  budgetLine: {
    table: "budget_lines",
    capability: "finance.edit",
    schema: z.object({ budget_id: reqId, category: z.enum(BUDGET_CATEGORIES), label: req(500), amount: dec(0), month: monthStart }),
    fields: [
      { name: "budget_id", type: "text", hidden: true, required: true },
      { name: "category", type: "select", options: BUDGET_CATEGORIES, enumKey: "budgetCategory", required: true, defaultValue: "equipement" },
      { name: "amount", type: "text", required: true }, { name: "label", type: "text", required: true, full: true },
      { name: "month", type: "date" },
    ],
    revalidate: ["layout:/projects", "layout:/finance"],
  },
  purchaseOrder: {
    table: "purchase_orders",
    capability: "purchases.edit",
    schema: z.object({
      project_id: reqId, supplier_org_id: reqId, reference: req(100), currency, ordered_on: date,
      budget_category: z.enum(BUDGET_CATEGORIES).nullish().or(z.literal("")).transform((v) => v || null), notes: txt(5000),
    }),
    fields: [
      projectId,
      { name: "supplier_org_id", type: "select", source: "suppliers", required: true, full: true },
      { name: "reference", type: "text", required: true }, { name: "currency", type: "text", max: 3, required: true },
      { name: "ordered_on", type: "date" }, { name: "budget_category", type: "select", options: BUDGET_CATEGORIES, enumKey: "budgetCategory" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["/projects/:project"],
  },
  poLine: {
    table: "po_lines",
    capability: "purchases.edit",
    schema: z.object({ po_id: reqId, line_no: z.coerce.number().int().min(1), reference: txt(100), designation: req(1000), quantity: dec(0.0001), unit: txt(30), unit_price: dec(0), tax_pct: pct }),
    fields: [
      { name: "po_id", type: "text", hidden: true, required: true },
      { name: "line_no", type: "number", required: true, min: 1 }, { name: "unit", type: "text" },
      { name: "reference", type: "text", max: 100 },
      { name: "designation", type: "text", required: true, full: true },
      { name: "quantity", type: "text", required: true, defaultValue: "1" }, { name: "unit_price", type: "text", required: true },
      { name: "tax_pct", type: "text", defaultValue: "0" },
    ],
    revalidate: ["layout:/projects"],
  },
  receipt: {
    table: "receipts",
    capability: "purchases.edit",
    schema: z.object({ po_line_id: reqId, received_on: reqDate, quantity: dec(0.0001), notes: txt(2000) }),
    fields: [
      { name: "po_line_id", type: "text", hidden: true, required: true },
      { name: "received_on", type: "date", required: true }, { name: "quantity", type: "text", required: true },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/projects"],
  },
  invoice: {
    table: "invoices",
    capability: "finance.edit",
    schema: z.object({
      project_id: reqId, direction: z.enum(["client", "fournisseur"]), kind: z.enum(["facture", "avoir"]), credited_invoice_id: id,
      org_id: reqId, po_id: id, number: txt(100), issue_date: reqDate, due_date: date, currency, amount_ht: optDec().transform((v) => v ?? "0"), tax_amount: optDec().transform((v) => v ?? "0"),
      notes: txt(5000),
    }),
    fields: [
      projectId,
      { name: "direction", type: "text", hidden: true, required: true },
      { name: "kind", type: "text", hidden: true, required: true, defaultValue: "facture" },
      { name: "credited_invoice_id", type: "text", hidden: true },
      { name: "org_id", type: "select", source: "organizations", required: true, full: true },
      { name: "po_id", type: "select", source: "pos", full: true },
      { name: "number", type: "text", hint: "finance.invoices.numberHint" }, { name: "currency", type: "text", max: 3, required: true },
      { name: "issue_date", type: "date", required: true }, { name: "due_date", type: "date" },
      { name: "amount_ht", type: "text", defaultValue: "0" }, { name: "tax_amount", type: "text", defaultValue: "0" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["/projects/:project", "layout:/finance"],
  },
  invoiceLine: {
    table: "invoice_lines",
    capability: "finance.edit",
    schema: z.object({
      invoice_id: reqId, position: intRange(0, 100000).default(0), reference: txt(100), description: req(1000), quantity: dec(0.0001), unit: txt(30), unit_price: dec(0),
      discount_pct: pct, tax_pct: pct, po_line_id: id,
    }),
    fields: [
      { name: "invoice_id", type: "text", hidden: true, required: true },
      { name: "reference", type: "text", max: 100 },
      { name: "description", type: "text", required: true, full: true },
      { name: "quantity", type: "text", required: true }, { name: "unit", type: "text" },
      { name: "unit_price", type: "text", required: true }, { name: "discount_pct", type: "text", defaultValue: "0" },
      { name: "tax_pct", type: "text", defaultValue: "0" }, { name: "position", type: "number" },
      { name: "po_line_id", type: "select", source: "poLines", full: true },
    ],
    revalidate: ["layout:/projects", "layout:/finance"],
  },
  expense: {
    table: "expenses",
    capability: "finance.edit",
    schema: z.object({
      project_id: reqId, employee_id: id, person_id: id, spent_on: reqDate, category: z.enum(EXPENSE_CATEGORIES), label: req(500), currency,
      amount_ttc: dec(0), tax_amount: optDec().transform((v) => v ?? "0"),
    }).refine((d) => Number(d.tax_amount) <= Number(d.amount_ttc), { path: ["tax_amount"], message: ">" }),
    fields: [
      projectId,
      { name: "person_id", type: "select", source: "hrPeople" }, { name: "employee_id", type: "select", source: "users" },
      { name: "spent_on", type: "date", required: true },
      { name: "category", type: "select", options: EXPENSE_CATEGORIES, enumKey: "expenseCategory", required: true, defaultValue: "transport" },
      { name: "currency", type: "text", max: 3, required: true },
      { name: "label", type: "text", required: true, full: true },
      { name: "amount_ttc", type: "text", required: true }, { name: "tax_amount", type: "text", defaultValue: "0" },
    ],
    revalidate: ["/projects/:project", "layout:/finance"],
  },
  bankAccount: {
    table: "bank_accounts",
    capability: "finance.edit",
    schema: z.object({
      legal_entity_id: reqId, name: req(200), bank: txt(200), account_ref: txt(60), currency, opening_balance: signedDec, opening_date: reqDate,
    }),
    fields: [
      { name: "legal_entity_id", type: "select", source: "entities", required: true }, { name: "currency", type: "text", max: 3, required: true },
      { name: "name", type: "text", required: true, full: true }, { name: "bank", type: "text" }, { name: "account_ref", type: "text" },
      { name: "opening_balance", type: "text", required: true, defaultValue: "0" }, { name: "opening_date", type: "date", required: true },
    ],
    revalidate: ["layout:/finance"],
  },
  payment: {
    table: "payments",
    capability: "finance.edit",
    schema: z.object({
      legal_entity_id: reqId, direction: z.enum(["encaissement", "decaissement"]), org_id: reqId, paid_on: reqDate, currency, amount: dec(0.01),
      method: z.enum(PAYMENT_METHODS).nullish().or(z.literal("")).transform((v) => v || null), reference: txt(200), bank_account_id: id, notes: txt(2000),
    }),
    fields: [
      { name: "legal_entity_id", type: "select", source: "entities", required: true },
      { name: "direction", type: "select", options: ["encaissement", "decaissement"], enumKey: "paymentDirection", required: true },
      { name: "org_id", type: "select", source: "organizations", required: true, full: true },
      { name: "paid_on", type: "date", required: true }, { name: "currency", type: "text", max: 3, required: true },
      { name: "amount", type: "text", required: true },
      { name: "method", type: "select", options: PAYMENT_METHODS, enumKey: "paymentMethod", defaultValue: "virement" },
      { name: "reference", type: "text" }, { name: "bank_account_id", type: "select", source: "bankAccounts" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/finance", "layout:/projects"],
  },
  payrollRun: {
    table: "payroll_runs",
    capability: "finance.edit",
    schema: z.object({
      legal_entity_id: reqId, period: reqDate.transform((v) => `${v.slice(0, 7)}-01`), reference: req(100), label: txt(300), currency, amount: dec(0),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal("")).transform((v) => v || null), notes: txt(2000),
    }),
    fields: [
      { name: "legal_entity_id", type: "select", source: "entities", required: true },
      { name: "period", type: "date", required: true }, { name: "reference", type: "text", required: true },
      { name: "label", type: "text" }, { name: "currency", type: "text", max: 3, required: true, defaultValue: "EUR" },
      { name: "amount", type: "text", required: true }, { name: "due_date", type: "date" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/finance"],
  },
  payrollPayment: {
    table: "payroll_payments",
    capability: "finance.edit",
    schema: z.object({
      run_id: reqId, legal_entity_id: reqId, paid_on: reqDate, amount: dec(0.01),
      method: z.enum(PAYMENT_METHODS).nullish().or(z.literal("")).transform((v) => v || null), reference: txt(200), bank_account_id: id,
    }),
    fields: [
      { name: "run_id", type: "text", hidden: true, required: true }, { name: "legal_entity_id", type: "text", hidden: true, required: true },
      { name: "paid_on", type: "date", required: true }, { name: "amount", type: "text", required: true },
      { name: "method", type: "select", options: PAYMENT_METHODS, enumKey: "paymentMethod", defaultValue: "virement" },
      { name: "reference", type: "text" }, { name: "bank_account_id", type: "select", source: "bankAccounts" },
    ],
    revalidate: ["layout:/finance"],
  },
  payrollLine: {
    table: "payroll_lines",
    capability: "finance.edit",
    schema: z.object({
      run_id: reqId, person_id: reqId, gross_salary: dec(0), employer_charges: optDec().transform((v) => v ?? "0"),
      other_costs: optDec().transform((v) => v ?? "0"), net_pay: optDec(), notes: txt(1000),
    }),
    fields: [
      { name: "run_id", type: "text", hidden: true, required: true },
      { name: "person_id", type: "select", source: "employees", required: true, full: true },
      { name: "gross_salary", type: "text", required: true }, { name: "employer_charges", type: "text", defaultValue: "0" },
      { name: "other_costs", type: "text", defaultValue: "0" }, { name: "net_pay", type: "text" },
      { name: "notes", type: "text", full: true },
    ],
    revalidate: ["layout:/finance"],
  },
  equipment: {
    table: "equipment",
    capability: "biomedical.edit",
    schema: z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9._/-]{1,40}$/).nullish().or(z.literal("")).transform((v) => v || ""),
      designation: req(300), family: txt(100), manufacturer: txt(200), model: txt(200), serial_number: txt(100),
      organization_id: id, site_id: id, location_id: id, status: z.enum(EQUIPMENT_STATUSES), criticality: z.enum(CRITICALITIES),
      commissioned_on: date, warranty_end: date, notes: txt(5000), project_id: id, acquisition_value: optDec(),
      // Audit 2026-12 : devise et base de coût de la valeur d'acquisition (devise du projet par défaut, base « manuel »)
      acquisition_currency: currency.nullish().or(z.literal("")).transform((v) => v || null),
      acquisition_basis: z.enum(ACQUISITION_BASES).nullish().or(z.literal("")).transform((v) => v || null),
    }),
    fields: [
      { name: "project_id", type: "select", source: "projects", full: true },
      { name: "designation", type: "text", required: true, full: true },
      { name: "code", type: "text" }, { name: "family", type: "text" },
      { name: "manufacturer", type: "text" }, { name: "model", type: "text" }, { name: "serial_number", type: "text" },
      { name: "status", type: "select", options: EQUIPMENT_STATUSES, enumKey: "equipmentStatus", required: true, defaultValue: "en_service" },
      { name: "criticality", type: "select", options: CRITICALITIES, enumKey: "criticality", required: true, defaultValue: "moyenne" },
      { name: "organization_id", type: "select", source: "organizations", full: true },
      { name: "site_id", type: "select", source: "sites" }, { name: "location_id", type: "select", source: "locations" },
      { name: "commissioned_on", type: "date" }, { name: "warranty_end", type: "date" },
      { name: "acquisition_value", type: "text" }, { name: "acquisition_currency", type: "text", max: 3 },
      { name: "acquisition_basis", type: "select", options: ACQUISITION_BASES, enumKey: "acquisitionBasis" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  maintenancePlan: {
    table: "maintenance_plans",
    capability: "biomedical.validate",
    schema: z.object({
      equipment_id: reqId, project_id: id, label: req(300), periodicity_months: intRange(1, 120), last_done_on: date, next_due_on: reqDate,
      active: z.boolean(), notes: txt(2000),
    }),
    fields: [
      { name: "equipment_id", type: "text", hidden: true, required: true },
      { name: "label", type: "text", required: true, full: true },
      { name: "periodicity_months", type: "number", required: true, min: 1, max: 120, defaultValue: "12" },
      { name: "next_due_on", type: "date", required: true }, { name: "last_done_on", type: "date" },
      { name: "project_id", type: "select", source: "projects" },
      { name: "active", type: "checkbox", defaultValue: "true" }, { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/biomedical", "/today"],
  },
  part: {
    table: "parts",
    capability: "biomedical.edit",
    schema: z.object({ reference: req(100), designation: req(300), unit: txt(30), min_qty: dec(0) }),
    fields: [
      { name: "reference", type: "text", required: true }, { name: "unit", type: "text" },
      { name: "designation", type: "text", required: true, full: true },
      { name: "min_qty", type: "text", defaultValue: "0" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  stockMovement: {
    table: "stock_movements",
    capability: "biomedical.edit",
    schema: z.object({
      part_id: reqId, intervention_id: id, project_id: id, kind: z.enum(STOCK_KINDS), quantity: signedDec, moved_on: reqDate, notes: txt(1000), unit_cost: optDec(),
    }).refine((d) => d.unit_cost === null || (d.kind === "entree" && !!d.project_id), { path: ["unit_cost"], message: "cost" }).transform((d) => ({ ...d, quantity: d.kind === "sortie" ? String(-Math.abs(Number(d.quantity))) : d.kind === "entree" ? String(Math.abs(Number(d.quantity))) : d.quantity })),
    fields: [
      { name: "intervention_id", type: "text", hidden: true }, { name: "project_id", type: "text", hidden: true },
      { name: "part_id", type: "select", source: "parts", required: true, full: true },
      { name: "kind", type: "select", options: STOCK_KINDS, enumKey: "stockKind", required: true, defaultValue: "sortie" },
      { name: "quantity", type: "text", required: true }, { name: "moved_on", type: "date", required: true },
      { name: "unit_cost", type: "text" },
      { name: "notes", type: "text", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  partReservation: {
    table: "part_reservations",
    capability: "biomedical.edit",
    schema: z.object({ intervention_id: reqId, part_id: reqId, quantity: dec(0.001), needed_on: date, note: txt(500) }),
    fields: [
      { name: "intervention_id", type: "text", hidden: true, required: true },
      { name: "part_id", type: "select", source: "parts", required: true, full: true },
      { name: "quantity", type: "text", required: true }, { name: "needed_on", type: "date" },
      { name: "note", type: "text", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  intervention: {
    table: "interventions",
    capability: "biomedical.edit",
    schema: z.object({
      project_id: reqId, site_id: id, types: z.array(z.enum(INTERVENTION_TYPES)).min(1), title: req(300), started_on: reqDate, ended_on: date,
      lead_id: id, co_workers: txt(500), work_done: txt(20000), result: z.enum(INTERVENTION_RESULTS).nullish().or(z.literal("")).transform((v) => v || null),
      recommendations: txt(10000), duration_hours: optDec(), downtime_hours: optDec(),
    }),
    fields: [
      { name: "project_id", type: "select", source: "projects", required: true, full: true },
      { name: "title", type: "text", required: true, full: true },
      { name: "types", type: "multiselect", options: INTERVENTION_TYPES, enumKey: "interventionType", required: true, full: true },
      { name: "started_on", type: "date", required: true }, { name: "ended_on", type: "date" },
      { name: "site_id", type: "select", source: "sites" }, { name: "lead_id", type: "select", source: "users" },
      { name: "co_workers", type: "text", full: true },
      { name: "work_done", type: "textarea", full: true },
      { name: "result", type: "select", options: INTERVENTION_RESULTS, enumKey: "interventionResult" },
      { name: "duration_hours", type: "text" }, { name: "downtime_hours", type: "text" },
      { name: "recommendations", type: "textarea", full: true },
    ],
    revalidate: ["layout:/biomedical", "/projects/:project"],
  },
  measurement: {
    table: "measurements",
    capability: "biomedical.edit",
    schema: z.object({
      intervention_id: reqId, equipment_id: id, label: req(200), value: signedDec, unit: txt(30),
      min_value: signedDec.nullish().or(z.literal("")).transform((v) => v || null), max_value: signedDec.nullish().or(z.literal("")).transform((v) => v || null),
      criterion_source: txt(500),
    }).refine((d) => (d.min_value === null && d.max_value === null) || !!d.criterion_source, { path: ["criterion_source"], message: "source" }),
    fields: [
      { name: "intervention_id", type: "text", hidden: true, required: true },
      { name: "label", type: "text", required: true, full: true },
      { name: "value", type: "text", required: true }, { name: "unit", type: "text" },
      { name: "equipment_id", type: "select", source: "equipment", full: true },
      { name: "min_value", type: "text" }, { name: "max_value", type: "text" },
      { name: "criterion_source", type: "text", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  trainingAttendee: {
    table: "training_attendees",
    capability: "biomedical.edit",
    schema: z.object({ intervention_id: reqId, full_name: req(200), job_title: txt(200), organization: txt(200) }),
    fields: [
      { name: "intervention_id", type: "text", hidden: true, required: true },
      { name: "full_name", type: "text", required: true, full: true },
      { name: "job_title", type: "text" }, { name: "organization", type: "text" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  workOrder: {
    table: "work_orders",
    capability: "biomedical.edit",
    schema: z.object({
      project_id: reqId, equipment_id: id, title: req(300), description: txt(5000), requested_by: txt(200),
      reported_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/), priority: z.enum(WO_PRIORITIES), equipment_down: z.boolean(),
      assignee_id: id, planned_on: date,
    }),
    fields: [
      projectId,
      { name: "title", type: "text", required: true, full: true },
      { name: "equipment_id", type: "select", source: "equipment", full: true },
      { name: "priority", type: "select", options: WO_PRIORITIES, enumKey: "woPriority", required: true, defaultValue: "normale" },
      { name: "reported_at", type: "datetime-local", required: true },
      { name: "equipment_down", type: "checkbox" },
      { name: "requested_by", type: "text" },
      { name: "description", type: "textarea", full: true },
      { name: "assignee_id", type: "select", source: "users" }, { name: "planned_on", type: "date" },
    ],
    revalidate: ["layout:/biomedical", "/projects/:project", "/today"],
  },
  gmaoSettings: {
    table: "gmao_settings",
    capability: "biomedical.validate",
    schema: z.object({
      project_id: reqId, hourly_rate: optDec(), target_urgente_h: intRange(1, 8760), target_haute_h: intRange(1, 8760),
      target_normale_h: intRange(1, 8760), target_basse_h: intRange(1, 8760), availability_target: dec(0).refine((v) => Number(v) <= 100),
    }),
    fields: [
      projectId,
      { name: "hourly_rate", type: "text" }, { name: "availability_target", type: "text", required: true, defaultValue: "95" },
      { name: "target_urgente_h", type: "number", required: true, min: 1, defaultValue: "4" },
      { name: "target_haute_h", type: "number", required: true, min: 1, defaultValue: "24" },
      { name: "target_normale_h", type: "number", required: true, min: 1, defaultValue: "72" },
      { name: "target_basse_h", type: "number", required: true, min: 1, defaultValue: "168" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  gmaoBudgetLine: {
    table: "gmao_budget_lines",
    capability: "biomedical.validate",
    schema: z.object({ project_id: reqId, year: intRange(2000, 2100), category: z.enum(COST_CATEGORIES), amount: dec(0), notes: txt(2000) }),
    fields: [
      projectId, { name: "year", type: "number", required: true, min: 2000, max: 2100 },
      { name: "category", type: "select", options: COST_CATEGORIES, enumKey: "costCategory", required: true },
      { name: "amount", type: "text", required: true }, { name: "notes", type: "text", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  maintenanceCost: {
    table: "maintenance_costs",
    capability: "biomedical.edit",
    schema: z.object({
      project_id: reqId, incurred_on: reqDate, category: z.enum(COST_CATEGORIES), nature: z.enum(COST_NATURES), label: req(300), amount: dec(0.01),
      equipment_id: id, work_order_id: id,
    }),
    fields: [
      projectId, { name: "work_order_id", type: "text", hidden: true },
      { name: "label", type: "text", required: true, full: true },
      { name: "incurred_on", type: "date", required: true }, { name: "amount", type: "text", required: true },
      { name: "category", type: "select", options: COST_CATEGORIES, enumKey: "costCategory", required: true, defaultValue: "pieces" },
      { name: "nature", type: "select", options: COST_NATURES, enumKey: "costNature", required: true, defaultValue: "correctif" },
      { name: "equipment_id", type: "select", source: "equipment", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  gmaoTechnician: {
    table: "gmao_technicians",
    capability: "biomedical.validate",
    schema: z.object({
      project_id: reqId, full_name: req(200), company: txt(200), user_id: id, skills: tags, hourly_rate: optDec(),
      habilitations: txt(2000), habilitation_expires: date, active: z.boolean(),
    }),
    fields: [
      projectId, { name: "full_name", type: "text", required: true }, { name: "company", type: "text" },
      { name: "user_id", type: "select", source: "users" }, { name: "hourly_rate", type: "text" },
      { name: "skills", type: "tags", full: true },
      { name: "habilitations", type: "textarea", full: true }, { name: "habilitation_expires", type: "date" },
      { name: "active", type: "checkbox", defaultValue: "true" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  interventionWorker: {
    table: "intervention_workers",
    capability: "biomedical.edit",
    schema: z.object({ intervention_id: reqId, technician_id: reqId, hours: dec(0.01).refine((v) => Number(v) <= 1000), notes: txt(1000) }),
    fields: [
      { name: "intervention_id", type: "text", hidden: true, required: true },
      { name: "technician_id", type: "select", source: "technicians", required: true, full: true },
      { name: "hours", type: "text", required: true }, { name: "notes", type: "text" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  gmaoProtocol: {
    table: "gmao_protocols",
    capability: "biomedical.validate",
    schema: z.object({
      project_id: reqId, name: req(300), intervention_type: z.enum(INTERVENTION_TYPES), family: txt(100), reference: txt(500), revision: txt(30), active: z.boolean(),
    }),
    fields: [
      projectId, { name: "name", type: "text", required: true, full: true },
      { name: "intervention_type", type: "select", options: INTERVENTION_TYPES, enumKey: "interventionType", required: true, defaultValue: "preventive" },
      { name: "family", type: "text" }, { name: "reference", type: "text", full: true }, { name: "revision", type: "text" },
      { name: "active", type: "checkbox", defaultValue: "true" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  gmaoProtocolItem: {
    table: "gmao_protocol_items",
    capability: "biomedical.validate",
    schema: z.object({
      protocol_id: reqId, position: intRange(0, 10000), label: req(300), kind: z.enum(PROTOCOL_ITEM_KINDS), unit: txt(30),
      min_value: signedDec.nullish().or(z.literal("")).transform((v) => v || null), max_value: signedDec.nullish().or(z.literal("")).transform((v) => v || null),
      criterion_source: txt(500), required: z.boolean(),
    })
      .refine((d) => d.kind === "mesure" || (d.min_value === null && d.max_value === null), { path: ["kind"], message: "kind" })
      .refine((d) => (d.min_value === null && d.max_value === null) || !!d.criterion_source, { path: ["criterion_source"], message: "source" }),
    fields: [
      { name: "protocol_id", type: "text", hidden: true, required: true },
      { name: "label", type: "text", required: true, full: true },
      { name: "kind", type: "select", options: PROTOCOL_ITEM_KINDS, enumKey: "protocolItemKind", required: true, defaultValue: "check" },
      { name: "position", type: "number", min: 0, required: true, defaultValue: "10" },
      { name: "unit", type: "text" }, { name: "min_value", type: "text" }, { name: "max_value", type: "text" },
      { name: "criterion_source", type: "text", full: true },
      { name: "required", type: "checkbox", defaultValue: "true" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  tool: {
    table: "tools",
    capability: "biomedical.edit",
    schema: z.object({
      project_id: id, code: z.string().trim().toUpperCase().regex(/^[A-Z0-9._/-]{1,40}$/), kind: z.enum(TOOL_KINDS), designation: req(300),
      manufacturer: txt(200), model: txt(200), serial_number: txt(100), status: z.enum(TOOL_STATUSES),
      calibration_months: optInt.refine((v) => v === null || (v >= 1 && v <= 120)), notes: txt(2000),
    }),
    fields: [
      { name: "project_id", type: "select", source: "projects", full: true },
      { name: "code", type: "text", required: true },
      { name: "kind", type: "select", options: TOOL_KINDS, enumKey: "toolKind", required: true, defaultValue: "ecme" },
      { name: "designation", type: "text", required: true, full: true },
      { name: "manufacturer", type: "text" }, { name: "model", type: "text" }, { name: "serial_number", type: "text" },
      { name: "status", type: "select", options: TOOL_STATUSES, enumKey: "toolStatus", required: true, defaultValue: "disponible" },
      { name: "calibration_months", type: "number", min: 1, max: 120 },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  toolCalibration: {
    table: "tool_calibrations",
    capability: "biomedical.edit",
    schema: z.object({
      tool_id: reqId, calibrated_on: reqDate, due_on: reqDate, provider: txt(200), certificate_ref: req(200), result: z.enum(CALIBRATION_RESULTS), notes: txt(2000),
    }).refine((d) => d.due_on > d.calibrated_on, { path: ["due_on"], message: "date" }),
    fields: [
      { name: "tool_id", type: "text", hidden: true, required: true },
      { name: "calibrated_on", type: "date", required: true }, { name: "due_on", type: "date", required: true },
      { name: "certificate_ref", type: "text", required: true }, { name: "provider", type: "text" },
      { name: "result", type: "select", options: CALIBRATION_RESULTS, enumKey: "calibrationResult", required: true, defaultValue: "conforme" },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  interventionTool: {
    table: "intervention_tools",
    capability: "biomedical.edit",
    schema: z.object({ intervention_id: reqId, tool_id: reqId }),
    fields: [
      { name: "intervention_id", type: "text", hidden: true, required: true },
      { name: "tool_id", type: "select", source: "tools", required: true, full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  stockLevel: {
    table: "stock_levels",
    capability: "biomedical.edit",
    schema: z.object({ project_id: reqId, part_id: reqId, min_qty: dec(0), bin: txt(100) }),
    fields: [
      projectId, { name: "part_id", type: "select", source: "parts", required: true, full: true },
      { name: "min_qty", type: "text", required: true, defaultValue: "0" }, { name: "bin", type: "text" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  equipmentAccessory: {
    table: "equipment_accessories",
    capability: "biomedical.edit",
    schema: z.object({
      equipment_id: reqId, designation: req(300), reference: txt(100), serial_number: txt(100), quantity: intRange(1, 10000),
      status: z.enum(ACCESSORY_STATUSES), consumable: z.boolean(), expires_on: date, notes: txt(1000),
    }),
    fields: [
      { name: "equipment_id", type: "text", hidden: true, required: true },
      { name: "designation", type: "text", required: true, full: true },
      { name: "reference", type: "text" }, { name: "serial_number", type: "text" },
      { name: "quantity", type: "number", min: 1, required: true, defaultValue: "1" },
      { name: "status", type: "select", options: ACCESSORY_STATUSES, enumKey: "accessoryStatus", required: true, defaultValue: "present" },
      { name: "consumable", type: "checkbox" }, { name: "expires_on", type: "date" },
      { name: "notes", type: "text", full: true },
    ],
    revalidate: ["layout:/biomedical"],
  },
  workshopJob: {
    table: "workshop_jobs",
    capability: "biomedical.edit",
    schema: z.object({
      project_id: reqId, equipment_id: reqId, work_order_id: id, received_on: reqDate, received_from: txt(200), condition_in: txt(2000),
      accessories_in: txt(1000), diagnosis: txt(5000), repair_done: txt(5000), returned_to: txt(200),
    }),
    fields: [
      projectId, { name: "work_order_id", type: "text", hidden: true },
      { name: "equipment_id", type: "select", source: "equipment", required: true, full: true },
      { name: "received_on", type: "date", required: true }, { name: "received_from", type: "text" },
      { name: "condition_in", type: "textarea", full: true }, { name: "accessories_in", type: "text", full: true },
      { name: "diagnosis", type: "textarea", full: true }, { name: "repair_done", type: "textarea", full: true },
      { name: "returned_to", type: "text" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  modelDocument: {
    table: "model_documents",
    capability: "biomedical.edit",
    schema: z.object({
      manufacturer: req(200), model: txt(200), doc_type: z.enum(MODEL_DOC_TYPES), title: req(300), revision: txt(30), language: txt(10), issued_on: date,
    }),
    fields: [
      { name: "title", type: "text", required: true, full: true },
      { name: "doc_type", type: "select", options: MODEL_DOC_TYPES, enumKey: "modelDocType", required: true },
      { name: "manufacturer", type: "text", required: true }, { name: "model", type: "text" },
      { name: "revision", type: "text" }, { name: "language", type: "text" }, { name: "issued_on", type: "date" },
    ],
    revalidate: ["layout:/biomedical"],
  },
  hrPerson: {
    table: "hr_people",
    capability: "hr.costs",
    schema: z.object({
      full_name: req(200), job_title: txt(200), employer_entity_id: id, employer_org_id: id, contract_type: z.enum(HR_CONTRACT_TYPES),
      start_on: date, end_on: date, user_id: id, count_in_finance: z.boolean(), email, phone: txt(50), notes: txt(5000), skills: tags, languages: tags,
    }).refine((d) => !!d.employer_entity_id !== !!d.employer_org_id, { path: ["employer_org_id"], message: "employer" })
      .refine((d) => !d.start_on || !d.end_on || d.end_on >= d.start_on, { path: ["end_on"], message: "<" }),
    fields: [
      { name: "full_name", type: "text", required: true }, { name: "job_title", type: "text" },
      { name: "employer_entity_id", type: "select", source: "entities" }, { name: "employer_org_id", type: "select", source: "organizations" },
      { name: "contract_type", type: "select", options: HR_CONTRACT_TYPES, enumKey: "hrContractType", required: true, defaultValue: "cdi" },
      { name: "user_id", type: "select", source: "users" },
      { name: "start_on", type: "date" }, { name: "end_on", type: "date" },
      { name: "email", type: "email" }, { name: "phone", type: "text" },
      { name: "skills", type: "tags", full: true }, { name: "languages", type: "tags", full: true },
      { name: "count_in_finance", type: "checkbox", defaultValue: "true", full: true },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/resources", "layout:/projects", "layout:/finance"],
  },
  hrCostRate: {
    table: "hr_cost_rates",
    capability: "hr.costs",
    schema: z.object({
      person_id: reqId, effective_from: monthStart.refine((v) => !!v), currency, gross_salary: dec(0), employer_charges: optDec().transform((v) => v ?? "0"),
      other_costs: optDec().transform((v) => v ?? "0"), note: txt(1000),
    }),
    fields: [
      { name: "person_id", type: "text", hidden: true, required: true },
      { name: "effective_from", type: "date", required: true }, { name: "currency", type: "text", max: 3, required: true },
      { name: "gross_salary", type: "text", required: true }, { name: "employer_charges", type: "text", defaultValue: "0" },
      { name: "other_costs", type: "text", defaultValue: "0" }, { name: "note", type: "text", full: true },
    ],
    revalidate: ["layout:/resources", "layout:/projects", "layout:/finance"],
  },
  hrAbsence: {
    table: "hr_absences",
    capability: "hr.costs",
    schema: z.object({ person_id: reqId, kind: z.enum(HR_ABSENCE_KINDS), start_on: reqDate, end_on: reqDate, note: txt(500) })
      .refine((d) => d.end_on >= d.start_on, { path: ["end_on"], message: "<" }),
    fields: [
      { name: "person_id", type: "text", hidden: true, required: true },
      { name: "kind", type: "select", options: HR_ABSENCE_KINDS, enumKey: "hrAbsenceKind", required: true, defaultValue: "conges" },
      { name: "start_on", type: "date", required: true }, { name: "end_on", type: "date", required: true },
      { name: "note", type: "text", full: true },
    ],
    revalidate: ["layout:/resources"],
  },
  hrMission: {
    table: "hr_missions",
    capability: "hr.view",
    schema: z.object({
      person_id: reqId, project_id: id, purpose: req(300), destination: req(200), country, start_on: reqDate, end_on: reqDate,
      status: z.enum(HR_MISSION_STATUSES), transport: txt(500), lodging: txt(500), notes: txt(2000),
    }).refine((d) => d.end_on >= d.start_on, { path: ["end_on"], message: "<" }),
    fields: [
      { name: "person_id", type: "select", source: "hrPeople", required: true },
      { name: "project_id", type: "select", source: "projects" },
      { name: "purpose", type: "text", required: true, full: true },
      { name: "destination", type: "text", required: true }, { name: "country", type: "text", max: 2 },
      { name: "start_on", type: "date", required: true }, { name: "end_on", type: "date", required: true },
      { name: "status", type: "select", options: HR_MISSION_STATUSES, enumKey: "hrMissionStatus", required: true, defaultValue: "prevue" },
      { name: "transport", type: "text", full: true }, { name: "lodging", type: "text", full: true },
      { name: "notes", type: "textarea", full: true },
    ],
    revalidate: ["layout:/resources", "layout:/projects"],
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
