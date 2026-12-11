import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
beforeAll(async () => { f = await createFixture(); });
afterAll(async () => { await sql.end(); });

describe("isolation multi-tenant (RLS)", () => {
  it("un membre ne voit que les entités de son tenant", async () => {
    const rows = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT tenant_id FROM legal_entities`);
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.tenant_id === f.tenantA)).toBe(true);
  });

  it("forcer le tenant d'un autre ne donne rien sans adhésion", async () => {
    const rows = await asUser(f.users.adminA, f.tenantB, (tx) => tx`SELECT id FROM legal_entities`);
    expect(rows).toHaveLength(0);
    const tenants = await asUser(f.users.adminA, f.tenantB, (tx) => tx`SELECT id FROM tenants`);
    expect(tenants).toHaveLength(0);
  });

  it("impossible d'insérer dans un autre tenant", async () => {
    await expect(
      asUser(f.users.adminA, f.tenantA, (tx) =>
        tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${f.tenantB}, 'HACK', 'x', 'FR', 'EUR')`),
    ).rejects.toThrow(/row-level security/);
  });

  it("impossible de déplacer une ligne vers un autre tenant", async () => {
    await expect(
      asUser(f.users.adminA, f.tenantA, (tx) => tx`UPDATE legal_entities SET tenant_id = ${f.tenantB} WHERE id = ${f.entityA}`),
    ).rejects.toThrow();
  });

  it("un technicien ne peut pas créer d'entité juridique", async () => {
    await expect(
      asUser(f.users.techA, f.tenantA, (tx) =>
        tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${f.tenantA}, 'TECH', 'x', 'FR', 'EUR')`),
    ).rejects.toThrow(/row-level security/);
  });

  it("les sessions et tentatives de connexion sont inaccessibles au rôle applicatif", async () => {
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT * FROM sessions`)).rejects.toThrow(/permission denied/);
  });

  it("le hash de mot de passe n'est pas lisible", async () => {
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT password_hash FROM users`)).rejects.toThrow(/permission denied/);
  });

  it("les utilisateurs d'un autre tenant sont invisibles", async () => {
    const rows = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT id FROM users`);
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(f.users.techA);
    expect(ids).not.toContain(f.users.adminB);
  });

  it("restriction par entité juridique", async () => {
    await asSystem(async (tx) => {
      const [m] = await tx`SELECT id FROM memberships WHERE user_id = ${f.users.financeA}`;
      await tx`INSERT INTO membership_entities (tenant_id, membership_id, legal_entity_id) VALUES (${f.tenantA}, ${m!.id}, ${f.entityA2})`;
    });
    const rows = await asUser(f.users.financeA, f.tenantA, (tx) => tx`SELECT id FROM legal_entities`);
    expect(rows.map((r) => r.id)).toEqual([f.entityA2]);
  });
});

describe("audit append-only", () => {
  it("journalise les modifications avec acteur et diff", async () => {
    await asUser(f.users.adminA, f.tenantA, (tx) => tx`UPDATE legal_entities SET name = 'Entité FR renommée' WHERE id = ${f.entityA}`);
    const [ev] = await asSystem((tx) => tx`SELECT * FROM audit_events WHERE record_id = ${f.entityA} AND operation = 'UPDATE' ORDER BY id DESC LIMIT 1`);
    expect(ev!.actor_id).toBe(f.users.adminA);
    expect(ev!.changes.name).toEqual({ old: "Entité FR", new: "Entité FR renommée" });
  });

  it("incrémente la version", async () => {
    const [row] = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT version FROM legal_entities WHERE id = ${f.entityA}`);
    expect(row!.version).toBeGreaterThan(1);
  });

  it("refuse la modification ou suppression d'événements d'audit, même par le propriétaire", async () => {
    // Chemin système (kbio_system, 0034) : aucun droit UPDATE / DELETE
    await expect(asSystem((tx) => tx`DELETE FROM audit_events`)).rejects.toThrow(/permission denied/);
    await expect(asSystem((tx) => tx`UPDATE audit_events SET operation = 'INSERT'`)).rejects.toThrow(/permission denied/);
    // Propriétaire connecté directement (migrations) : le déclencheur refuse
    await expect(sql.begin((tx) => tx`DELETE FROM audit_events`)).rejects.toThrow(/ajout seul/);
    await expect(sql.begin((tx) => tx`UPDATE audit_events SET operation = 'INSERT'`)).rejects.toThrow(/ajout seul/);
  });

  it("le technicien ne lit pas le journal d'audit", async () => {
    const rows = await asUser(f.users.techA, f.tenantA, (tx) => tx`SELECT id FROM audit_events`);
    expect(rows).toHaveLength(0);
  });
});
