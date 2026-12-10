import { getTranslations } from "next-intl/server";
import { FieldApp, type FieldProject } from "@/components/field/field-app";
import { DataMenu } from "@/components/data-io/data-menu";
import { can } from "@/lib/auth/permissions";
import { FieldPanels, FieldTiles, loadField } from "./dashboard";
import { PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("field");

/** Interface terrain : saisie d'interventions hors ligne (brouillons locaux) et synchronisation explicite. */
export default async function FieldPage() {
  const user = await requirePage("field.use");
  const t = await getTranslations();
  const data = await dbAsCurrentUser(async (tx) => {
    const projects = await tx`SELECT p.id, p.code || ' — ' || p.title AS label FROM projects p
      WHERE p.archived_at IS NULL AND p.status IN ('preparation','actif','suspendu','cloture') AND app.project_write_ok(p.tenant_id, p.id)
        AND (p.manager_id = ${user.userId} OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ${user.userId}))
      ORDER BY p.code LIMIT 200`;
    const sites = projects.length ? await tx`SELECT ps.project_id, s.id AS value, s.name AS label FROM project_sites ps JOIN sites s ON s.id = ps.site_id
      WHERE ps.project_id = ANY(${projects.map((p) => p.id as string)}) ORDER BY s.name` : [];
    return { projects, sites };
  });
  const rows = await loadField(user.userId);
  const projects: FieldProject[] = data.projects.map((p) => ({
    id: String(p.id), label: String(p.label),
    sites: data.sites.filter((s) => s.project_id === p.id).map((s) => ({ value: String(s.value), label: String(s.label) })),
  }));
  return (
    <>
      <PageHeader title={t("field.title")} description={t("field.subtitle")}
        actions={can(user.role, "inbox.use") ? <DataMenu canImport={false} canDeposit /> : undefined} />
      <FieldTiles rows={rows} projectCount={projects.length} />
      <FieldApp userId={user.userId} projects={projects} />
      <FieldPanels rows={rows} />
    </>
  );
}
