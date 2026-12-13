"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import type { ProjectType } from "@/lib/domain/enums";
import { resolveFx } from "@/lib/queries/fx";
import { currencyDecimals, roundMoney } from "@/lib/domain/money";
import { PROJECT_TEMPLATES } from "@/lib/domain/projects";
import { RECORD_DEFS, formDataToRecord, type RecordKind } from "@/lib/records/defs";
import { mapError, zodFieldErrors, type ActionState } from "./result";
import { serverToday } from "@/lib/time/server";

const ARCHIVABLE = new Set<RecordKind>(["organization", "contact", "site", "location", "hrPerson"]);

function revalidate(kind: RecordKind, projectId: unknown, recordId?: string) {
  for (const p of RECORD_DEFS[kind].revalidate as string[]) {
    if (p.includes(":project")) { if (typeof projectId === "string") revalidatePath(p.replace(":project", projectId)); }
    else if (p.includes(":id")) { if (recordId) revalidatePath(p.replace(":id", recordId)); }
    else if (p.startsWith("layout:")) revalidatePath(p.slice(7), "layout");
    else revalidatePath(p);
  }
}

type Row = Record<string, string | number | boolean | string[] | null>;

/** Pièces financières : date de référence du taux (taux daté vers la devise du projet, conservé sur la pièce). */
const FX_DATE: Partial<Record<RecordKind, string>> = { contract: "signed_on", purchaseOrder: "ordered_on", invoice: "issue_date", expense: "spent_on" };

async function applyFx(tx: Tx, kind: RecordKind, data: Row, editId: string | null) {
  const col = FX_DATE[kind];
  if (!col) return;
  const [p] = await tx`SELECT currency FROM projects WHERE id = ${data.project_id as string}`;
  if (!p) throw Object.assign(new Error("project"), { code: "42501" });
  const day = (data[col] as string | null) ?? (await serverToday());
  if (editId) {
    const [cur] = await tx`SELECT currency, ${tx(col)}::text AS d, fx_rate::text AS fx_rate FROM ${tx(RECORD_DEFS[kind].table)} WHERE id = ${editId}`;
    if (cur && cur.currency === data.currency && (cur.d ?? null) === (data[col] ?? null)) return; // taux conservé
  }
  Object.assign(data, await resolveFx(tx, String(data.currency), String(p.currency), day));
}

/**
 * Audit 2026-12 : valeur d'acquisition saisie arrondie selon les règles monétaires centralisées (devise saisie, sinon celle du projet).
 * Sans devise connue, la base refuse la valeur (app.equipment_acquisition_defaults).
 */
async function roundAcquisition(tx: Tx, data: Row) {
  if (data.acquisition_value === null || data.acquisition_value === undefined) return;
  let ccy = data.acquisition_currency as string | null;
  if (!ccy && data.project_id) {
    const [p] = await tx`SELECT currency FROM projects WHERE id = ${data.project_id as string}`;
    ccy = (p?.currency as string | undefined) ?? null;
  }
  if (ccy) data.acquisition_value = roundMoney(String(data.acquisition_value), ccy).toFixed(currencyDecimals(ccy));
}

/** Paiement corrigé : taux des affectations recalculés à la (nouvelle) date de paiement. */
async function refreshAllocationFx(tx: Tx, paymentId: string) {
  const rows = await tx`SELECT a.id, p.paid_on::text AS paid_on, p.currency, pr.currency AS project_currency FROM payment_allocations a
    JOIN payments p ON p.id = a.payment_id JOIN invoices i ON i.id = a.invoice_id JOIN projects pr ON pr.id = i.project_id WHERE a.payment_id = ${paymentId}`;
  for (const r of rows) {
    const fx = await resolveFx(tx, String(r.currency), String(r.project_currency), String(r.paid_on));
    await tx`UPDATE payment_allocations SET ${tx(fx)} WHERE id = ${r.id as string}`;
  }
}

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
      if (kind === "projectMember") {
        await tx`INSERT INTO project_members ${tx({ ...data, tenant_id: u.tenantId, created_by: u.userId })}
                 ON CONFLICT (project_id, user_id) DO UPDATE SET project_role = EXCLUDED.project_role`;
        return;
      }
      await applyFx(tx, kind, data, editId);
      if (kind === "equipment") await roundAcquisition(tx, data);
      if (typeof id === "string" && id) {
        const res = await tx`UPDATE ${tx(def.table)} SET ${tx(data)} WHERE id = ${id} AND version = ${version}`;
        if (res.count === 0) throw new Error("VERSION_CONFLICT");
        if (kind === "payment") await refreshAllocationFx(tx, id);
      } else {
        await tx`INSERT INTO ${tx(def.table)} ${tx({ ...data, id: newId, tenant_id: u.tenantId })}`;
      }
    });
    revalidate(kind, data.project_id, editId ?? newId);
    return { ok: true, data: { id: editId ?? newId } };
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
