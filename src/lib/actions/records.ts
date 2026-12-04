"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import type { ProjectType } from "@/lib/domain/enums";
import { PROJECT_TEMPLATES } from "@/lib/domain/projects";
import { RECORD_DEFS, formDataToRecord, type RecordKind } from "@/lib/records/defs";
import { mapError, zodFieldErrors, type ActionState } from "./result";

const ARCHIVABLE = new Set<RecordKind>(["organization", "contact", "site", "location"]);

/** Numérotation automatique des lignes dans leur parent (si non saisie). */
const AUTO_NUMBER: Partial<Record<RecordKind, { column: string; parent: string }>> = {
  requirement: { column: "line_no", parent: "rfq_id" },
  quoteLine: { column: "line_no", parent: "quote_id" },
  proposalLine: { column: "line_no", parent: "version_id" },
  proposalVersion: { column: "version_no", parent: "opportunity_id" },
};

/** Éléments de travail supprimables (la RLS et les triggers restent la barrière : versions validées immuables). */
const DELETABLE = new Set<RecordKind>(["requirement", "rfqSupplier", "supplierQuote", "quoteLine", "proposalLine", "proposalVersion"]);

function revalidate(kind: RecordKind, projectId: unknown, recordId?: string, opportunityId?: unknown) {
  for (const p of RECORD_DEFS[kind].revalidate as string[]) {
    if (p.includes(":opportunity")) { if (typeof opportunityId === "string") revalidatePath(p.replace(":opportunity", opportunityId)); }
    else if (p.includes(":project")) { if (typeof projectId === "string") revalidatePath(p.replace(":project", projectId)); }
    else if (p.includes(":id")) { if (recordId) revalidatePath(p.replace(":id", recordId)); }
    else revalidatePath(p);
  }
}

type Row = Record<string, string | number | boolean | string[] | null>;

/** Projet : code auto (ENTITÉ-AAAA-NNN), devise par défaut de l'entité, modèle (onglets, jalons). */
async function saveProject(tx: Tx, tenantId: string, data: Row, id: string | null, version: number, newId: string) {
  const { apply_template, ...row } = data;
  if (id) {
    const { code, ...rest } = row;
    const patch = code ? { ...rest, code } : rest;
    if (!patch.currency) delete patch.currency;
    const res = await tx`UPDATE projects SET ${tx(patch)} WHERE id = ${id} AND version = ${version}`;
    if (res.count === 0) throw new Error("VERSION_CONFLICT");
    return;
  }
  const [entity] = await tx`SELECT code, currency, country FROM legal_entities WHERE id = ${row.legal_entity_id as string}`;
  if (!entity) throw Object.assign(new Error("entity"), { code: "42501" });
  const code = row.code ?? (await tx`SELECT app.next_project_code(${entity.code as string}) AS c`)[0]!.c;
  const type = row.project_type as ProjectType;
  const template = PROJECT_TEMPLATES[type];
  await tx`INSERT INTO projects ${tx({
    ...row, id: newId, tenant_id: tenantId, code, currency: row.currency ?? entity.currency, country: row.country ?? entity.country,
    hidden_tabs: template.hiddenTabs,
  })}`;
  if (apply_template && template.milestones.length) {
    const start = row.start_date ? new Date(row.start_date as string) : new Date();
    for (const [i, title] of template.milestones.entries()) {
      const due = new Date(start.getTime() + (i + 1) * 14 * 86_400_000).toISOString().slice(0, 10);
      await tx`INSERT INTO milestones (tenant_id, project_id, title, due_date) VALUES (${tenantId}, ${newId}, ${title}, ${due})`;
    }
  }
}

/** Opportunité : code OPP-AAAA-NNN, devise par défaut de l'entité, responsable par défaut = créateur. */
async function saveOpportunity(tx: Tx, tenantId: string, userId: string, data: Row, id: string | null, version: number, newId: string) {
  if (id) {
    const patch = { ...data };
    if (!patch.currency) delete patch.currency;
    const res = await tx`UPDATE opportunities SET ${tx(patch)} WHERE id = ${id} AND version = ${version}`;
    if (res.count === 0) throw new Error("VERSION_CONFLICT");
    return;
  }
  const [entity] = await tx`SELECT currency, country FROM legal_entities WHERE id = ${data.legal_entity_id as string}`;
  if (!entity) throw Object.assign(new Error("entity"), { code: "42501" });
  const [{ c }] = (await tx`SELECT app.next_code('OPP') AS c`) as unknown as [{ c: string }];
  await tx`INSERT INTO opportunities ${tx({
    ...data, id: newId, tenant_id: tenantId, code: c, currency: data.currency ?? entity.currency, country: data.country ?? entity.country,
    owner_id: data.owner_id ?? userId,
  })}`;
}

/** Création / modification générique : capacité → Zod → RLS → verrou optimiste. */
export async function saveRecordAction(kind: RecordKind, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const def = RECORD_DEFS[kind];
    if (!def) return { error: "errors.validation" };
    await requireCapability(def.capability);
    const parsed = def.schema.safeParse(formDataToRecord(def.fields, form));
    if (!parsed.success) return { error: "errors.validation", fieldErrors: zodFieldErrors(parsed.error) };
    const data = parsed.data as Row;
    const id = form.get("id");
    const version = Number(form.get("version") ?? 0);
    const newId = randomUUID();
    const editId = typeof id === "string" && id ? id : null;
    await dbAsCurrentUser(async (tx, u) => {
      if (kind === "project") return saveProject(tx, u.tenantId, data, editId, version, newId);
      if (kind === "opportunity") return saveOpportunity(tx, u.tenantId, u.userId, data, editId, version, newId);
      const auto = AUTO_NUMBER[kind];
      if (auto && !editId && data[auto.column] == null && typeof data[auto.parent] === "string") {
        const [{ n }] = (await tx`SELECT coalesce(max(${tx(auto.column)}), 0) + 1 AS n FROM ${tx(def.table)} WHERE ${tx(auto.parent)} = ${data[auto.parent] as string}`) as unknown as [{ n: number }];
        data[auto.column] = n;
      }
      if (auto && editId && data[auto.column] == null) delete data[auto.column];
      if (kind === "projectMember") {
        await tx`INSERT INTO project_members ${tx({ ...data, tenant_id: u.tenantId, created_by: u.userId })}
                 ON CONFLICT (project_id, user_id) DO UPDATE SET project_role = EXCLUDED.project_role`;
        return;
      }
      if (typeof id === "string" && id) {
        const res = await tx`UPDATE ${tx(def.table)} SET ${tx(data)} WHERE id = ${id} AND version = ${version}`;
        if (res.count === 0) throw new Error("VERSION_CONFLICT");
      } else {
        await tx`INSERT INTO ${tx(def.table)} ${tx({ ...data, id: newId, tenant_id: u.tenantId })}`;
      }
    });
    revalidate(kind, data.project_id, editId ?? newId, data.opportunity_id);
    return { ok: true, data: { id: editId ?? newId } };
  } catch (e) {
    return mapError(e);
  }
}

/** Suppression d'un élément de travail Business (lignes, fournisseurs consultés, devis, brouillons d'offre). */
export async function deleteRecordAction(kind: RecordKind, id: string): Promise<ActionState> {
  try {
    if (!DELETABLE.has(kind)) return { error: "errors.validation" };
    const def = RECORD_DEFS[kind];
    await requireCapability(def.capability);
    const res = await dbAsCurrentUser((tx) => tx`DELETE FROM ${tx(def.table)} WHERE id = ${z.uuid().parse(id)} RETURNING opportunity_id`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidate(kind, null, undefined, res[0]!.opportunity_id);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

export async function setArchivedAction(kind: RecordKind, id: string, archived: boolean): Promise<ActionState> {
  try {
    if (!ARCHIVABLE.has(kind)) return { error: "errors.validation" };
    const def = RECORD_DEFS[kind];
    await requireCapability(def.capability);
    z.uuid().parse(id);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE ${tx(def.table)} SET archived_at = ${archived ? new Date() : null} WHERE id = ${id}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidate(kind, null);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

export async function removeProjectMemberAction(projectId: string, userId: string): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const res = await dbAsCurrentUser((tx) => tx`DELETE FROM project_members WHERE project_id = ${z.uuid().parse(projectId)} AND user_id = ${z.uuid().parse(userId)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Changement rapide de statut (actions) depuis les listes et Aujourd'hui. */
export async function setActionStatusAction(id: string, status: string): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const s = z.enum(["a_faire", "en_cours", "bloquee", "faite", "annulee"]).parse(status);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE actions SET status = ${s} WHERE id = ${z.uuid().parse(id)} RETURNING project_id`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidatePath("/today");
    if (res[0]?.project_id) revalidatePath(`/projects/${res[0].project_id}`);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Report d'une action (Aujourd'hui → « reporter »). */
export async function postponeActionAction(id: string, days: number): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const d = z.number().int().min(1).max(90).parse(days);
    const res = await dbAsCurrentUser((tx) => tx`
      UPDATE actions SET due_date = greatest(coalesce(due_date, current_date), current_date) + ${d}::int WHERE id = ${z.uuid().parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidatePath("/today");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

const STATUS = z.enum(["preparation", "actif", "suspendu", "cloture", "cloture_final", "annule"]);

/** Changement de statut projet avec motif (historisé par trigger, transition contrôlée en base). */
export async function changeProjectStatusAction(projectId: string, status: string, reason: string): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const s = STATUS.parse(status);
    const r = z.string().trim().max(1000).parse(reason);
    const res = await dbAsCurrentUser(async (tx) => {
      await tx`SELECT set_config('app.reason', ${r}, true)`;
      return tx`UPDATE projects SET status = ${s} WHERE id = ${z.uuid().parse(projectId)}`;
    });
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${projectId}`);
    revalidatePath("/projects");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Masque/affiche un onglet du projet (aucune donnée supprimée). */
export async function toggleProjectTabAction(projectId: string, tab: string, hidden: boolean): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const tb = z.enum(["technique", "achats", "finances", "documents", "reporting", "risques", "planning"]).parse(tab);
    const res = await dbAsCurrentUser((tx) => hidden
      ? tx`UPDATE projects SET hidden_tabs = array_append(array_remove(hidden_tabs, ${tb}), ${tb}) WHERE id = ${projectId}`
      : tx`UPDATE projects SET hidden_tabs = array_remove(hidden_tabs, ${tb}) WHERE id = ${projectId}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
