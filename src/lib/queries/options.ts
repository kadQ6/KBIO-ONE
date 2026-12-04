import "server-only";
import type { Tx } from "@/lib/db";
import type { Option, OptionsMap } from "@/components/records/record-form";
import type { OptionSource } from "@/lib/records/defs";

/** Charge les listes d'options demandées (sous RLS, donc limitées au périmètre visible). */
export async function loadOptions(tx: Tx, sources: OptionSource[], ctx: { projectId?: string } = {}): Promise<OptionsMap> {
  const out: OptionsMap = {};
  const map = async (rows: Promise<{ value: string; label: string }[]>): Promise<Option[]> => (await rows).map((r) => ({ value: r.value, label: r.label }));
  for (const s of new Set(sources)) {
    switch (s) {
      case "users":
        out.users = await map(tx`SELECT u.id AS value, u.full_name AS label FROM users u JOIN memberships m ON m.user_id = u.id
          WHERE m.tenant_id = app.current_tenant_id() AND m.is_active ORDER BY u.full_name`);
        break;
      case "organizations":
        out.organizations = await map(tx`SELECT id AS value, name AS label FROM organizations WHERE archived_at IS NULL ORDER BY name LIMIT 1000`);
        break;
      case "sites":
        out.sites = ctx.projectId
          ? await map(tx`SELECT s.id AS value, s.name AS label FROM sites s
              WHERE s.archived_at IS NULL AND (s.id IN (SELECT site_id FROM project_sites WHERE project_id = ${ctx.projectId})
                OR NOT EXISTS (SELECT 1 FROM project_sites WHERE project_id = ${ctx.projectId})) ORDER BY s.name LIMIT 1000`)
          : await map(tx`SELECT id AS value, name AS label FROM sites WHERE archived_at IS NULL ORDER BY name LIMIT 1000`);
        break;
      case "entities":
        out.entities = await map(tx`SELECT id AS value, code || ' — ' || name AS label FROM legal_entities WHERE archived_at IS NULL ORDER BY code`);
        break;
      case "projects":
        out.projects = await map(tx`SELECT id AS value, code || ' — ' || title AS label FROM projects
          WHERE archived_at IS NULL AND status NOT IN ('cloture_final','annule') ORDER BY code LIMIT 1000`);
        break;
      case "milestones":
        out.milestones = ctx.projectId
          ? await map(tx`SELECT id AS value, title AS label FROM milestones WHERE project_id = ${ctx.projectId} ORDER BY due_date`)
          : [];
        break;
    }
  }
  return out;
}
