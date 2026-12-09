import "server-only";
import type { Tx } from "@/lib/db";
import type { Option, OptionsMap } from "@/components/records/record-form";
import type { OptionSource } from "@/lib/records/defs";

/** Charge les listes d'options demandées (sous RLS, donc limitées au périmètre visible). */
export async function loadOptions(tx: Tx, sources: OptionSource[], ctx: { projectId?: string; opportunityId?: string; interventionId?: string; poId?: string; entityId?: string } = {}): Promise<OptionsMap> {
  const out: OptionsMap = {};
  const map = async (rows: Promise<{ value: string; label: string }[]>): Promise<Option[]> => (await rows).map((r) => ({ value: r.value, label: r.label }));
  for (const s of new Set(sources)) {
    switch (s) {
      case "locations":
        out.locations = await map(tx`SELECT l.id AS value, s.name || ' — ' || l.name AS label FROM locations l JOIN sites s ON s.id = l.site_id
          WHERE l.archived_at IS NULL ORDER BY s.name, l.name LIMIT 2000`);
        break;
      case "equipment":
        out.equipment = ctx.interventionId
          ? await map(tx`SELECT e.id AS value, e.code || ' — ' || e.designation AS label FROM intervention_equipment ie JOIN equipment e ON e.id = ie.equipment_id
              WHERE ie.intervention_id = ${ctx.interventionId} ORDER BY e.code`)
          : ctx.projectId
            ? await map(tx`SELECT e.id AS value, e.code || ' — ' || e.designation AS label FROM equipment e
                WHERE e.project_id = ${ctx.projectId} AND e.archived_at IS NULL ORDER BY e.code LIMIT 2000`)
            : await map(tx`SELECT id AS value, code || ' — ' || designation AS label FROM equipment WHERE archived_at IS NULL ORDER BY code LIMIT 2000`);
        break;
      case "technicians":
        out.technicians = ctx.projectId
          ? await map(tx`SELECT id AS value, full_name || coalesce(' — ' || company, '') AS label FROM gmao_technicians
              WHERE project_id = ${ctx.projectId} AND active ORDER BY full_name`)
          : [];
        break;
      case "protocols":
        out.protocols = ctx.projectId
          ? await map(tx`SELECT id AS value, name || coalesce(' (rév. ' || revision || ')', '') AS label FROM gmao_protocols
              WHERE project_id = ${ctx.projectId} AND active ORDER BY name`)
          : [];
        break;
      case "tools":
        // Instruments disponibles de la base ou communs ; l'échéance d'étalonnage est affichée, la validité contrôlée en base
        out.tools = await map(tx`SELECT id AS value, code || ' — ' || designation || coalesce(' (étal. → ' || to_char(calibration_due_on, 'DD/MM/YYYY') || ')', '') AS label
          FROM tools WHERE status = 'disponible' AND (project_id IS NULL OR project_id = ${ctx.projectId ?? null}::uuid) ORDER BY code LIMIT 1000`);
        break;
      case "poLines":
        out.poLines = ctx.poId
          ? await map(tx`SELECT id AS value, line_no || '. ' || designation || ' — ' || quantity::float || ' × ' || unit_price::float AS label FROM po_lines
              WHERE po_id = ${ctx.poId} ORDER BY line_no`)
          : [];
        break;
      case "hrPeople":
        out.hrPeople = await map(tx`SELECT p.id AS value, p.full_name || coalesce(' — ' || coalesce(le.code, o.name), '') AS label
          FROM hr_people p LEFT JOIN legal_entities le ON le.id = p.employer_entity_id LEFT JOIN organizations o ON o.id = p.employer_org_id
          WHERE p.archived_at IS NULL ORDER BY p.full_name LIMIT 2000`);
        break;
      case "employees":
        // Salariés d'une entité (lignes de paie) ; sans entité : tous les salariés visibles
        out.employees = await map(tx`SELECT p.id AS value, p.full_name || coalesce(' — ' || p.job_title, '') AS label FROM hr_people p
          WHERE p.archived_at IS NULL AND p.employer_entity_id IS NOT NULL AND (${ctx.entityId ?? null}::uuid IS NULL OR p.employer_entity_id = ${ctx.entityId ?? null}::uuid)
          ORDER BY p.full_name LIMIT 2000`);
        break;
      case "externals":
        // Intervenants externes (consultants, sous-traitants) : rémunérés par facture
        out.externals = await map(tx`SELECT p.id AS value, p.full_name || coalesce(' — ' || o.name, '') AS label FROM hr_people p
          LEFT JOIN organizations o ON o.id = p.employer_org_id WHERE p.archived_at IS NULL AND p.employer_org_id IS NOT NULL ORDER BY p.full_name LIMIT 2000`);
        break;
      case "parts":
        out.parts = await map(tx`SELECT id AS value, reference || ' — ' || designation AS label FROM parts WHERE archived_at IS NULL ORDER BY reference LIMIT 2000`);
        break;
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
      case "suppliers":
        out.suppliers = await map(tx`SELECT id AS value, name AS label FROM organizations
          WHERE archived_at IS NULL AND kinds && ARRAY['fournisseur','fabricant'] ORDER BY name LIMIT 1000`);
        break;
      case "contacts":
        out.contacts = await map(tx`SELECT c.id AS value, concat_ws(' ', c.first_name, c.last_name) || coalesce(' — ' || o.name, '') AS label
          FROM contacts c LEFT JOIN organizations o ON o.id = c.organization_id WHERE c.archived_at IS NULL ORDER BY c.last_name LIMIT 1000`);
        break;
      case "opportunities":
        out.opportunities = await map(tx`SELECT id AS value, title AS label FROM opportunities WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 500`);
        break;
      case "pos":
        out.pos = ctx.projectId
          ? await map(tx`SELECT po.id AS value, po.reference || ' — ' || o.name || ' (' || po.currency || ')' AS label FROM purchase_orders po
              JOIN organizations o ON o.id = po.supplier_org_id WHERE po.project_id = ${ctx.projectId} AND po.status NOT IN ('demande','annulee') ORDER BY po.reference`)
          : [];
        break;
      case "bankAccounts":
        out.bankAccounts = await map(tx`SELECT id AS value, name || ' (' || currency || ')' AS label FROM bank_accounts WHERE archived_at IS NULL ORDER BY name`);
        break;
      case "rfqs":
        out.rfqs = ctx.opportunityId
          ? await map(tx`SELECT id AS value, title AS label FROM rfqs WHERE opportunity_id = ${ctx.opportunityId} ORDER BY created_at`)
          : [];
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
