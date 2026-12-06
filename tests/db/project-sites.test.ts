import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let project: string, site: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); site = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO sites (id, tenant_id, name) VALUES (${site}, ${f.tenantA}, '[FICTIF] Site rattaché')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"PS-" + randomUUID().slice(0, 6).toUpperCase()}, 'Sites du projet', ${f.entityA}, 'installation', 'EUR')`;
  });
});

describe("projet ↔ sites", () => {
  it("rattachement par un gestionnaire ; technicien et autre espace refusés ; détachement", async () => {
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO project_sites (tenant_id, project_id, site_id) VALUES (${f.tenantA}, ${project}, ${site})`))
      .rejects.toThrow(/row-level security/);
    await A(f.users.adminA, (tx) => tx`INSERT INTO project_sites (tenant_id, project_id, site_id) VALUES (${f.tenantA}, ${project}, ${site})`);
    expect((await A(f.users.adminA, (tx) => tx`SELECT site_id FROM project_sites WHERE project_id = ${project}`)).length).toBe(1);
    expect((await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT site_id FROM project_sites WHERE project_id = ${project}`)).length).toBe(0);
    expect((await A(f.users.techA, (tx) => tx`DELETE FROM project_sites WHERE project_id = ${project}`)).count).toBe(0);
    expect((await A(f.users.adminA, (tx) => tx`DELETE FROM project_sites WHERE project_id = ${project}`)).count).toBe(1);
  });
});
