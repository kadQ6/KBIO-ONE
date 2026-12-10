import { z } from "zod";
import type { Tx } from "../db/context";
import { DEFAULT_TIME_ZONE } from "../../i18n/config";
import { isoDayIn } from "../domain/today";

/**
 * Création d'un projet complet depuis une description JSON (entité, client, fournisseurs, jalons, actions, note de journal).
 * Exécuté sous l'identité d'un utilisateur (RLS, triggers et audit appliqués). Aucun montant : ils se saisissent dans les écrans.
 * Idempotent : entité (code), organisations (nom) réutilisées ; projet refusé s'il existe déjà (même titre, même entité).
 */
const org = z.object({ name: z.string().trim().min(1).max(300), country: z.string().regex(/^[A-Z]{2}$/).optional() });
export const projectImportSchema = z.object({
  entity: z.object({ code: z.string().regex(/^[A-Z0-9_-]{2,20}$/), name: z.string().trim().min(1).max(200),
    country: z.string().regex(/^[A-Z]{2}$/), currency: z.string().regex(/^[A-Z]{3}$/) }),
  client: org,
  suppliers: z.array(org).max(50).default([]),
  project: z.object({
    title: z.string().trim().min(1).max(300),
    type: z.enum(["ingenierie", "installation", "oxygene", "maintenance", "vente", "audit", "conseil", "autre"]),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    country: z.string().regex(/^[A-Z]{2}$/).optional(),
    start_date: z.iso.date().optional(),
    contract_ref: z.string().max(200).optional(),
    description: z.string().max(5000).optional(),
  }),
  /** Jalons : date = début + after_days (indicative, à ajuster dans le Planning). */
  milestones: z.array(z.object({ title: z.string().trim().min(1).max(300), after_days: z.number().int().min(0).max(3650) })).max(50).default([]),
  actions: z.array(z.object({ title: z.string().trim().min(1).max(300), description: z.string().max(5000).optional(),
    priority: z.number().int().min(1).max(4).default(3) })).max(100).default([]),
  note: z.string().max(20000).optional(),
});
export type ProjectImport = z.input<typeof projectImportSchema>;

export class ProjectImportError extends Error {}

export async function importProject(tx: Tx, tenantId: string, userId: string, input: ProjectImport) {
  const d = projectImportSchema.parse(input);
  let [entity] = await tx`SELECT id, code, currency, country FROM legal_entities WHERE code = ${d.entity.code}`;
  if (!entity) [entity] = await tx`INSERT INTO legal_entities ${tx({ tenant_id: tenantId, created_by: userId, ...d.entity })} RETURNING id, code, currency, country`;
  const dup = await tx`SELECT code FROM projects WHERE legal_entity_id = ${entity!.id} AND lower(title) = lower(${d.project.title}) AND archived_at IS NULL`;
  if (dup.length) throw new ProjectImportError(`projet déjà existant (${dup[0]!.code})`);

  const orgId = async (o: z.infer<typeof org>, kind: string) => {
    const [found] = await tx`SELECT id, kinds FROM organizations WHERE lower(name) = lower(${o.name}) AND archived_at IS NULL LIMIT 1`;
    if (found) {
      if (!(found.kinds as string[]).includes(kind)) await tx`UPDATE organizations SET kinds = array_append(kinds, ${kind}) WHERE id = ${found.id}`;
      return found.id as string;
    }
    const [r] = await tx`INSERT INTO organizations ${tx({ tenant_id: tenantId, created_by: userId, name: o.name, country: o.country ?? null, kinds: [kind] })} RETURNING id`;
    return r!.id as string;
  };
  const clientId = await orgId(d.client, "client");
  for (const s of d.suppliers) await orgId(s, "fournisseur");

  const [{ c: code }] = (await tx`SELECT app.next_project_code(${entity!.code as string}) AS c`) as unknown as [{ c: string }];
  const start = d.project.start_date ?? isoDayIn(DEFAULT_TIME_ZONE);
  const [p] = await tx`INSERT INTO projects ${tx({
    tenant_id: tenantId, created_by: userId, manager_id: userId, code, title: d.project.title, legal_entity_id: entity!.id, client_org_id: clientId,
    project_type: d.project.type, currency: d.project.currency ?? entity!.currency, country: d.project.country ?? entity!.country,
    start_date: start, contract_ref: d.project.contract_ref ?? null, description: d.project.description ?? null,
  })} RETURNING id`;
  const projectId = p!.id as string;
  let prev: string | null = null;
  for (const m of d.milestones) {
    const due = new Date(Date.parse(start) + m.after_days * 86_400_000).toISOString().slice(0, 10);
    const [r] = await tx`INSERT INTO milestones (tenant_id, project_id, title, due_date, depends_on, created_by)
                         VALUES (${tenantId}, ${projectId}, ${m.title}, ${due}, ${prev}, ${userId}) RETURNING id`;
    prev = r!.id as string;
  }
  for (const a of d.actions) {
    await tx`INSERT INTO actions ${tx({ tenant_id: tenantId, project_id: projectId, created_by: userId, owner_id: userId,
      title: a.title, description: a.description ?? null, priority: a.priority })}`;
  }
  if (d.note) await tx`INSERT INTO activities (tenant_id, project_id, kind, body, created_by) VALUES (${tenantId}, ${projectId}, 'note', ${d.note}, ${userId})`;
  return { projectId, code, milestones: d.milestones.length, actions: d.actions.length, suppliers: d.suppliers.length };
}
