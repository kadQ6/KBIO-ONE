"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { WO_STATUSES } from "@/lib/domain/gmao";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();
const refresh = (projectId?: string) => {
  revalidatePath("/biomedical", "layout");
  revalidatePath("/today");
  if (projectId) revalidatePath(`/projects/${projectId}`);
};

/** Change le statut d'une demande / OT (transitions et horodatages contrôlés en base). Résolution et rejet exigent un texte. */
export async function setWorkOrderStatusAction(id: string, status: string, text?: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const s = z.enum(WO_STATUSES).parse(status);
    const note = z.string().trim().max(5000).optional().parse(text) || null;
    if ((s === "resolu" || s === "rejete") && !note) return { error: "errors.validation" };
    const rows = await dbAsCurrentUser((tx) => s === "resolu"
      ? tx`UPDATE work_orders SET status = ${s}, resolution = ${note} WHERE id = ${uuid.parse(id)} RETURNING project_id`
      : s === "rejete"
        ? tx`UPDATE work_orders SET status = ${s}, reject_reason = ${note} WHERE id = ${uuid.parse(id)} RETURNING project_id`
        : tx`UPDATE work_orders SET status = ${s} WHERE id = ${uuid.parse(id)} RETURNING project_id`);
    if (!rows.length) return { error: "errors.forbidden" };
    refresh(String(rows[0]!.project_id));
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Crée l'intervention corrective liée à l'OT (équipement rattaché) et passe l'OT « en cours ». */
export async function interventionFromWorkOrderAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const res = await dbAsCurrentUser(async (tx, u) => {
      const [w] = await tx`SELECT * FROM work_orders WHERE id = ${uuid.parse(id)}`;
      if (!w || w.intervention_id || !["demande", "planifie", "en_cours"].includes(String(w.status))) return null;
      const itv = randomUUID();
      await tx`INSERT INTO interventions ${tx({
        id: itv, tenant_id: u.tenantId, project_id: w.project_id, types: ["corrective"], title: `${w.code} — ${w.title}`.slice(0, 300),
        started_on: new Date().toISOString().slice(0, 10), lead_id: w.assignee_id ?? u.userId,
      })}`;
      if (w.equipment_id) await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id) VALUES (${u.tenantId}, ${itv}, ${w.equipment_id})`;
      await tx`UPDATE work_orders SET intervention_id = ${itv}, status = CASE WHEN status = 'en_cours' THEN status ELSE 'en_cours' END WHERE id = ${w.id}`;
      return { itv, project: String(w.project_id) };
    });
    if (!res) return { error: "errors.forbidden" };
    refresh(res.project);
    return { ok: true, data: { id: res.itv } };
  } catch (e) {
    return mapError(e);
  }
}

/** Suppression d'une ligne de budget ou d'un coût (périmètre contrôlé par RLS). */
export async function deleteGmaoRowAction(kind: "budget" | "cost", id: string): Promise<ActionState> {
  try {
    await requireCapability(kind === "budget" ? "biomedical.validate" : "biomedical.edit");
    const res = await dbAsCurrentUser((tx) => kind === "budget"
      ? tx`DELETE FROM gmao_budget_lines WHERE id = ${uuid.parse(id)}`
      : tx`DELETE FROM maintenance_costs WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Rattache / détache un site à la base GMAO (sites du projet). */
export async function setProjectSiteAction(projectId: string, siteId: string, linked: boolean): Promise<ActionState> {
  try {
    await requireCapability("biomedical.validate");
    const p = uuid.parse(projectId), s = uuid.parse(siteId);
    const res = await dbAsCurrentUser((tx, u) => linked
      ? tx`INSERT INTO project_sites (tenant_id, project_id, site_id) VALUES (${u.tenantId}, ${p}, ${s}) ON CONFLICT DO NOTHING`
      : tx`DELETE FROM project_sites WHERE project_id = ${p} AND site_id = ${s}`);
    if (!linked && res.count === 0) return { error: "errors.forbidden" };
    refresh(p);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
