import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let cdpA: string; let cdpA2: string; let lectureA: string;
let projectId: string;

beforeAll(async () => {
  f = await createFixture();
  await asSystem(async (tx) => {
    const mk = async (label: string, role: string) => {
      const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`${label}-${randomUUID()}@exemple.test`}, ${label}) RETURNING id`;
      await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, ${role})`;
      return u!.id as string;
    };
    cdpA = await mk("cdpA", "chef_projet");
    cdpA2 = await mk("cdpA2", "chef_projet");
    lectureA = await mk("lectureA", "lecture");
  });
  projectId = randomUUID();
  await asUser(cdpA, f.tenantA, (tx) => tx`
    INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
    VALUES (${projectId}, ${f.tenantA}, 'P-001', 'Projet test', ${f.entityA}, 'installation', 'EUR')`);
});
afterAll(async () => { await sql.end(); });

describe("périmètre projet", () => {
  it("le créateur devient responsable et voit son projet", async () => {
    const rows = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT project_role FROM project_members WHERE project_id = ${projectId}`);
    expect(rows.map((r) => r.project_role)).toEqual(["responsable"]);
  });

  it("un autre chef de projet non membre ne voit pas le projet ni son journal", async () => {
    expect(await asUser(cdpA2, f.tenantA, (tx) => tx`SELECT id FROM projects WHERE id = ${projectId}`)).toHaveLength(0);
    await expect(asUser(cdpA2, f.tenantA, (tx) => tx`
      INSERT INTO activities (tenant_id, project_id, kind, body) VALUES (${f.tenantA}, ${projectId}, 'note', 'x')`)).rejects.toThrow(/row-level security/);
  });

  it("la direction (lecteur global) voit le projet ; l'autre tenant non", async () => {
    expect(await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT id FROM projects`)).toHaveLength(1);
    expect(await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM projects`)).toHaveLength(0);
    expect(await asUser(f.users.adminB, f.tenantA, (tx) => tx`SELECT id FROM projects`)).toHaveLength(0);
  });

  it("la restriction d'entité masque les projets hors périmètre", async () => {
    await asSystem(async (tx) => {
      const [m] = await tx`SELECT id FROM memberships WHERE user_id = ${f.users.financeA}`;
      await tx`INSERT INTO membership_entities (tenant_id, membership_id, legal_entity_id) VALUES (${f.tenantA}, ${m!.id}, ${f.entityA2}) ON CONFLICT DO NOTHING`;
    });
    expect(await asUser(f.users.financeA, f.tenantA, (tx) => tx`SELECT id FROM projects`)).toHaveLength(0);
  });

  it("le lecteur ne peut pas écrire dans le journal", async () => {
    expect(await asUser(lectureA, f.tenantA, (tx) => tx`SELECT id FROM projects`)).toHaveLength(1);
    await expect(asUser(lectureA, f.tenantA, (tx) => tx`
      INSERT INTO activities (tenant_id, project_id, kind, body) VALUES (${f.tenantA}, ${projectId}, 'note', 'x')`)).rejects.toThrow(/row-level security/);
  });

  it("un technicien membre écrit dans le journal mais ne modifie pas la fiche", async () => {
    await asUser(cdpA, f.tenantA, (tx) => tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${f.tenantA}, ${projectId}, ${f.users.techA}, 'technicien')`);
    await asUser(f.users.techA, f.tenantA, (tx) => tx`INSERT INTO activities (tenant_id, project_id, kind, body) VALUES (${f.tenantA}, ${projectId}, 'visite', 'Visite de site')`);
    const res = await asUser(f.users.techA, f.tenantA, (tx) => tx`UPDATE projects SET title = 'piraté' WHERE id = ${projectId}`);
    expect(res.count).toBe(0);
  });

  it("transitions de statut contrôlées et historisées", async () => {
    await asUser(cdpA, f.tenantA, (tx) => tx`UPDATE projects SET status = 'actif' WHERE id = ${projectId}`);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`UPDATE projects SET status = 'preparation' WHERE id = ${projectId}`)).rejects.toThrow(/Transition/);
    const hist = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT from_status, to_status FROM project_status_history WHERE project_id = ${projectId} ORDER BY id`);
    expect(hist.map((h) => `${h.from_status}>${h.to_status}`)).toEqual(["null>preparation", "preparation>actif"]);
  });

  it("le code projet est unique par tenant et la numérotation incrémente", async () => {
    const [a] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT app.next_project_code('KFR') AS c`);
    const [b] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT app.next_project_code('KFR') AS c`);
    expect(a!.c).toMatch(/^KFR-\d{4}-001$/);
    expect(b!.c).toMatch(/^KFR-\d{4}-002$/);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`
      INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency) VALUES (${f.tenantA}, 'P-001', 'Doublon', ${f.entityA}, 'audit', 'EUR')`)).rejects.toThrow(/duplicate key/);
  });

  it("impossible de rattacher une entité d'un autre tenant (clé composite)", async () => {
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`
      INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency) VALUES (${f.tenantA}, 'P-X', 'x', ${f.entityB}, 'audit', 'EUR')`)).rejects.toThrow();
  });
});

describe("réserves", () => {
  it("un technicien ne lève pas une réserve ; le responsable oui, avec preuve", async () => {
    const id = randomUUID();
    await asUser(f.users.techA, f.tenantA, (tx) => tx`
      INSERT INTO reservations (id, tenant_id, project_id, title, is_blocking) VALUES (${id}, ${f.tenantA}, ${projectId}, 'Prise O2 non conforme', true)`);
    await expect(asUser(f.users.techA, f.tenantA, (tx) => tx`
      UPDATE reservations SET status = 'levee', lift_evidence = 'photo' WHERE id = ${id}`)).rejects.toThrow(/habilitées/);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`UPDATE reservations SET status = 'levee' WHERE id = ${id}`)).rejects.toThrow(/check constraint/);
    await asUser(cdpA, f.tenantA, (tx) => tx`UPDATE reservations SET status = 'levee', lift_evidence = 'PV contrôle n°12' WHERE id = ${id}`);
    const [r] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT lifted_by, lifted_at FROM reservations WHERE id = ${id}`);
    expect(r!.lifted_by).toBe(cdpA);
    expect(r!.lifted_at).not.toBeNull();
  });
});

describe("actions", () => {
  it("une action personnelle n'est visible que de son propriétaire/créateur et de la direction", async () => {
    const id = randomUUID();
    await asUser(cdpA, f.tenantA, (tx) => tx`INSERT INTO actions (id, tenant_id, title, owner_id) VALUES (${id}, ${f.tenantA}, 'Relancer', ${cdpA})`);
    expect(await asUser(cdpA2, f.tenantA, (tx) => tx`SELECT id FROM actions WHERE id = ${id}`)).toHaveLength(0);
    expect(await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT id FROM actions WHERE id = ${id}`)).toHaveLength(1);
  });
  it("completed_at est géré automatiquement", async () => {
    const id = randomUUID();
    await asUser(cdpA, f.tenantA, (tx) => tx`INSERT INTO actions (id, tenant_id, project_id, title) VALUES (${id}, ${f.tenantA}, ${projectId}, 'Livrer APS')`);
    await asUser(cdpA, f.tenantA, (tx) => tx`UPDATE actions SET status = 'faite' WHERE id = ${id}`);
    const [a] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT completed_at FROM actions WHERE id = ${id}`);
    expect(a!.completed_at).not.toBeNull();
  });
});

describe("recherche", () => {
  it("insensible aux accents et filtrée par RLS", async () => {
    await asUser(f.users.adminA, f.tenantA, (tx) => tx`INSERT INTO organizations (tenant_id, name, city) VALUES (${f.tenantA}, 'Hôpital Général', 'Kigali')`);
    await asUser(f.users.adminB, f.tenantB, (tx) => tx`INSERT INTO organizations (tenant_id, name) VALUES (${f.tenantB}, 'Hôpital Secret')`);
    const q = "hopital:*";
    const a = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT name FROM organizations WHERE search @@ to_tsquery('simple', ${q})`);
    expect(a.map((r) => r.name)).toEqual(["Hôpital Général"]);
  });
});
