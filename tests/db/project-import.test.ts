import { afterAll, describe, expect, it } from "vitest";
import { importProject, ProjectImportError, type ProjectImport } from "../../src/lib/ops/project-import";
import { asSystem, asUser, createFixture, sql } from "./helpers";

afterAll(async () => { await sql.end(); });

const input = (over: Partial<ProjectImport> = {}): ProjectImport => ({
  entity: { code: "PART-DJ", name: "Partenaire [FICTIF]", country: "DJ", currency: "DJF" },
  client: { name: "Client [FICTIF]", country: "DJ" },
  suppliers: [{ name: "Fournisseur A [FICTIF]", country: "FR" }, { name: "Client [FICTIF]" }],
  project: { title: "Fourniture matériel [FICTIF]", type: "installation", start_date: "2027-01-04" },
  milestones: [{ title: "Commande", after_days: 0 }, { title: "Livraison", after_days: 60 }],
  actions: [{ title: "Saisir le contrat", priority: 1 }, { title: "Créer les commandes" }],
  note: "Projet test",
  ...over,
});

describe("import de projet", () => {
  it("crée entité, organisations, projet, jalons chaînés, actions et note sous RLS ; refuse un doublon", async () => {
    const f = await createFixture();
    const r = await asUser(f.users.adminA, f.tenantA, (tx) => importProject(tx, f.tenantA, f.users.adminA, input()));
    expect(r.code).toMatch(/^PART-DJ-\d{4}-\d{3}$/);
    const [p] = await asSystem((tx) => tx`SELECT p.currency, p.country, p.manager_id, o.name AS client FROM projects p JOIN organizations o ON o.id = p.client_org_id WHERE p.id = ${r.projectId}`);
    expect(p).toMatchObject({ currency: "DJF", country: "DJ", manager_id: f.users.adminA, client: "Client [FICTIF]" });
    const ms = await asSystem((tx) => tx`SELECT title, due_date::text AS due, depends_on IS NOT NULL AS dep FROM milestones WHERE project_id = ${r.projectId} ORDER BY due_date`);
    expect(ms).toEqual([{ title: "Commande", due: "2027-01-04", dep: false }, { title: "Livraison", due: "2027-03-05", dep: true }]);
    const acts = await asSystem((tx) => tx`SELECT title, priority FROM actions WHERE project_id = ${r.projectId} ORDER BY priority`);
    expect(acts).toEqual([{ title: "Saisir le contrat", priority: 1 }, { title: "Créer les commandes", priority: 3 }]);
    const orgs = await asSystem((tx) => tx`SELECT name, kinds FROM organizations WHERE tenant_id = ${f.tenantA} ORDER BY name`);
    expect(orgs).toEqual([{ name: "Client [FICTIF]", kinds: ["client", "fournisseur"] }, { name: "Fournisseur A [FICTIF]", kinds: ["fournisseur"] }]);
    const [m] = await asSystem((tx) => tx`SELECT project_role FROM project_members WHERE project_id = ${r.projectId} AND user_id = ${f.users.adminA}`);
    expect(m!.project_role).toBe("responsable");
    const [n] = await asSystem((tx) => tx`SELECT count(*)::int AS n FROM activities WHERE project_id = ${r.projectId}`);
    expect(n!.n).toBe(1);

    await expect(asUser(f.users.adminA, f.tenantA, (tx) => importProject(tx, f.tenantA, f.users.adminA, input()))).rejects.toBeInstanceOf(ProjectImportError);
    // Réutilisation de l'entité et des organisations existantes
    await asUser(f.users.adminA, f.tenantA, (tx) => importProject(tx, f.tenantA, f.users.adminA, input({ project: { title: "Second [FICTIF]", type: "vente" } })));
    const [c] = await asSystem((tx) => tx`SELECT (SELECT count(*) FROM legal_entities WHERE tenant_id = ${f.tenantA} AND code = 'PART-DJ')::int AS e, (SELECT count(*) FROM organizations WHERE tenant_id = ${f.tenantA})::int AS o`);
    expect(c).toEqual({ e: 1, o: 2 });
  });

  it("refuse un technicien (RLS) et un JSON invalide", async () => {
    const f = await createFixture();
    await expect(asUser(f.users.techA, f.tenantA, (tx) => importProject(tx, f.tenantA, f.users.techA, input()))).rejects.toThrow();
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => importProject(tx, f.tenantA, f.users.adminA, input({ entity: { code: "bad code", name: "x", country: "DJ", currency: "DJF" } })))).rejects.toThrow();
  });
});
