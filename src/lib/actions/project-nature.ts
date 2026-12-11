"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import type { ProjectType } from "@/lib/domain/enums";
import {
  DOC_KINDS, effectiveTemplate, INDICATORS, missingPhaseMilestones, phaseProgress, sanitizeNatureData, templateConfigSchema, type TemplateConfig,
} from "@/lib/domain/project-natures";
import { serverToday } from "@/lib/time/server";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();

/** Données propres à la nature (formulaire adapté) : réservé aux gestionnaires du projet (RLS projects_update). */
export async function saveNatureDataAction(projectId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const id = uuid.parse(projectId);
    const res = await dbAsCurrentUser(async (tx) => {
      const [p] = await tx`SELECT project_type, template_config, app.project_manage_ok(tenant_id, id) AS ok FROM projects WHERE id = ${id} FOR UPDATE`;
      if (!p || !p.ok) return null;
      const tpl = effectiveTemplate(p.project_type as ProjectType, p.template_config);
      const data = sanitizeNatureData(tpl, Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)])));
      return tx`UPDATE projects SET nature_data = ${tx.json(data)}, updated_at = now() WHERE id = ${id}`;
    });
    if (!res || res.count === 0) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${id}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof Error && e.message === "NATURE_FIELD") return { error: "projects.nature.invalidField" };
    return mapError(e);
  }
}

/** Personnalisation du modèle : phases, indicateurs, documents, champs ajoutés. « reset » revient au modèle de la nature. */
export async function saveTemplateConfigAction(projectId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const id = uuid.parse(projectId);
    let config: TemplateConfig = {};
    if (form.get("reset") !== "1") {
      const lines = (k: string) => String(form.get(k) ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
      const parsed = templateConfigSchema.safeParse({
        phases: lines("phases"),
        indicators: form.getAll("indicators").map(String).filter((k) => (INDICATORS as readonly string[]).includes(k)),
        documents: form.getAll("documents").map(String).filter((k) => (DOC_KINDS as readonly string[]).includes(k)),
        extraFields: lines("extraFields"),
      });
      if (!parsed.success) return { error: "projects.nature.invalidConfig" };
      config = parsed.data;
      if (!config.phases?.length) delete config.phases;
      if (!config.extraFields?.length) delete config.extraFields;
    }
    const res = await dbAsCurrentUser((tx) => tx`UPDATE projects SET template_config = ${tx.json(config)}, updated_at = now() WHERE id = ${id}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${id}`);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Crée les jalons des phases qui n'en ont pas (aucun jalon existant n'est modifié). */
export async function createPhaseMilestonesAction(projectId: string): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const id = uuid.parse(projectId);
    const today = await serverToday();
    const n = await dbAsCurrentUser(async (tx, u) => {
      const [p] = await tx`SELECT project_type, template_config, start_date::text AS start, app.project_write_ok(tenant_id, id) AS ok FROM projects WHERE id = ${id} FOR UPDATE`;
      if (!p || !p.ok) return null;
      const tpl = effectiveTemplate(p.project_type as ProjectType, p.template_config);
      const ms = await tx`SELECT id, title, due_date::text AS due, status, achieved_on::text AS achieved FROM milestones WHERE project_id = ${id}`;
      const prog = phaseProgress(tpl.phases, ms.map((m) => ({ id: String(m.id), title: String(m.title), due: String(m.due), status: String(m.status), achieved: m.achieved ? String(m.achieved) : null })), today);
      const todo = missingPhaseMilestones(prog.phases, String(p.start ?? today) > today ? String(p.start) : today);
      for (const m of todo) await tx`INSERT INTO milestones (tenant_id, project_id, title, due_date) VALUES (${u.tenantId}, ${id}, ${m.title}, ${m.due})`;
      return todo.length;
    });
    if (n === null) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${id}`);
    return { ok: true, data: { count: String(n) } };
  } catch (e) {
    return mapError(e);
  }
}
