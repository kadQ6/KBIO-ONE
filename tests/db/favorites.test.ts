import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

vi.mock("server-only", () => ({}));
const { loadFavorites, isFavorite, loadSavedViews } = await import("../../src/lib/queries/favorites");

let f: Fixture;
let project: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID();
  await asSystem((tx) => tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, manager_id)
    VALUES (${project}, ${f.tenantA}, ${`KFR-2026-F${Math.floor(Math.random() * 90 + 10)}`}, '[FICTIF] Projet favori', ${f.entityA}, 'installation', 'EUR', ${f.users.adminA})`);
});
afterAll(async () => { await sql.end(); });

describe("favoris", () => {
  it("personnels : visibles uniquement par leur auteur, jamais pour le compte d'un autre", async () => {
    await A(f.users.adminA, (tx) => tx`INSERT INTO favorites (tenant_id, kind, target_id) VALUES (${f.tenantA}, 'project', ${project})`);
    const mine = await A(f.users.adminA, (tx) => loadFavorites(tx));
    expect(mine.map((x) => x.id)).toEqual([project]);
    expect(mine[0]!.href).toBe(`/projects/${project}`);
    expect(await A(f.users.adminA, (tx) => isFavorite(tx, "project", project))).toBe(true);
    expect(await A(f.users.financeA, (tx) => tx`SELECT 1 FROM favorites`)).toHaveLength(0);
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO favorites (tenant_id, user_id, kind, target_id) VALUES (${f.tenantA}, ${f.users.adminA}, 'project', ${randomUUID()})`)).rejects.toThrow(/row-level security/);
    await expect(asUser(f.users.adminB, f.tenantB, (tx) => tx`INSERT INTO favorites (tenant_id, kind, target_id) VALUES (${f.tenantA}, 'project', ${project})`)).rejects.toThrow(/row-level security/);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO favorites (tenant_id, kind, target_id) VALUES (${f.tenantA}, 'project', ${project})`)).rejects.toThrow(/duplicate|unique/);
  });

  it("enregistrement inaccessible (hors périmètre) ou archivé : n'apparaît pas", async () => {
    // technicien non membre : le favori existe mais le projet n'est pas lisible sous RLS
    await A(f.users.techA, (tx) => tx`INSERT INTO favorites (tenant_id, kind, target_id) VALUES (${f.tenantA}, 'project', ${project})`);
    expect(await A(f.users.techA, (tx) => loadFavorites(tx))).toHaveLength(0);
    await asSystem((tx) => tx`UPDATE projects SET archived_at = now() WHERE id = ${project}`);
    expect(await A(f.users.adminA, (tx) => loadFavorites(tx))).toHaveLength(0);
    await asSystem((tx) => tx`UPDATE projects SET archived_at = NULL WHERE id = ${project}`);
  });
});

describe("vues enregistrées", () => {
  it("privées, nom unique par liste, clé et taille contrôlées", async () => {
    await A(f.users.adminA, (tx) => tx`INSERT INTO saved_views (tenant_id, list_key, name, query) VALUES (${f.tenantA}, 'projects', 'En cours DJ', 'status=en_cours')`);
    expect((await A(f.users.adminA, (tx) => loadSavedViews(tx, "projects"))).map((v) => v.name)).toEqual(["En cours DJ"]);
    expect(await A(f.users.financeA, (tx) => loadSavedViews(tx, "projects"))).toHaveLength(0);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO saved_views (tenant_id, list_key, name, query) VALUES (${f.tenantA}, 'projects', 'En cours DJ', 'x=1')`)).rejects.toThrow(/duplicate|unique/);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO saved_views (tenant_id, list_key, name, query) VALUES (${f.tenantA}, 'Bad Key!', 'v', 'x=1')`)).rejects.toThrow(/check/);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO saved_views (tenant_id, list_key, name, query) VALUES (${f.tenantA}, 'projects', 'long', ${"x".repeat(1001)})`)).rejects.toThrow(/check/);
  });
});
