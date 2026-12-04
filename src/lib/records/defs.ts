/**
 * Définitions déclaratives des enregistrements simples (schéma Zod + champs de formulaire).
 * Partagé client/serveur : aucun secret. Le serveur applique en plus capacité + RLS.
 */
import { z } from "zod";
import type { Capability } from "@/lib/auth/permissions";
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
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const tags = z.array(z.string().trim().min(1).max(60)).max(30).default([]);
const intRange = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const url = z.url().max(500).nullish().or(z.literal("")).transform((v) => v || null);
const email = z.email().max(320).nullish().or(z.literal("")).transform((v) => v || null);

export type FieldType = "text" | "textarea" | "email" | "url" | "date" | "number" | "select" | "multiselect" | "checkbox" | "tags";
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
