import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { writeWorkbook } from "@/lib/spreadsheet";
import { serverToday } from "@/lib/time/server";

/** Export complet du parc (sous RLS) : équipements et plans de maintenance. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "biomedical.view")) return new Response("Not found", { status: 404 });
  const { eq, plans } = await dbAsCurrentUser(async (tx) => ({
    eq: await tx`SELECT e.code, e.designation, e.family, e.manufacturer, e.model, e.serial_number, o.name AS org, s.name AS site, l.name AS loc,
        e.status, e.criticality, e.commissioned_on::text AS c, e.warranty_end::text AS w, e.notes
      FROM equipment e LEFT JOIN organizations o ON o.id = e.organization_id LEFT JOIN sites s ON s.id = e.site_id LEFT JOIN locations l ON l.id = e.location_id
      WHERE e.archived_at IS NULL ORDER BY e.code`,
    plans: await tx`SELECT e.code, mp.label, mp.periodicity_months, mp.last_done_on::text AS l, mp.next_due_on::text AS n, mp.active
      FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id ORDER BY e.code, mp.next_due_on`,
  }));
  const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
  const buf = await writeWorkbook([
    { name: "Parc", header: ["Code", "Désignation", "Famille", "Fabricant", "Modèle", "N° de série", "Organisation", "Site", "Localisation", "État", "Criticité", "Mise en service", "Fin de garantie", "Notes"],
      rows: eq.map((r) => [r.code, r.designation, r.family, r.manufacturer, r.model, r.serial_number, r.org, r.site, r.loc, r.status, r.criticality, r.c, r.w, r.notes].map(s)),
      widths: [14, 32, 16, 16, 16, 16, 24, 20, 18, 14, 10, 14, 14, 30] },
    { name: "Maintenance", header: ["Code", "Plan", "Périodicité (mois)", "Dernière", "Prochaine", "Actif"],
      rows: plans.map((r) => [s(r.code), s(r.label), Number(r.periodicity_months), s(r.l), s(r.n), r.active ? "oui" : "non"]), widths: [14, 30, 18, 12, 12, 8] },
  ]);
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="parc-${(await serverToday())}.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
}
