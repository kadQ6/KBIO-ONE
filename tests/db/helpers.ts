import "dotenv/config";
import postgres from "postgres";
import { runAsSystem, runAsUser, type Tx } from "../../src/lib/db/context";

export const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4, onnotice: () => {} });

export interface Fixture {
  tenantA: string;
  tenantB: string;
  users: Record<"adminA" | "techA" | "financeA" | "adminB", string>;
  entityA: string;
  entityA2: string;
  entityB: string;
}

let counter = 0;

/** Crée deux tenants isolés avec utilisateurs et entités (données fictives). */
export async function createFixture(): Promise<Fixture> {
  const n = `${Date.now().toString(36)}${counter++}`;
  return runAsSystem(sql, async (tx) => {
    const [ta] = await tx`INSERT INTO tenants (name, slug) VALUES ('Tenant A', ${"ta-" + n}) RETURNING id`;
    const [tb] = await tx`INSERT INTO tenants (name, slug) VALUES ('Tenant B', ${"tb-" + n}) RETURNING id`;
    const mk = async (label: string, tenant: string, role: string) => {
      const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`${label}-${n}@exemple.test`}, ${label}) RETURNING id`;
      await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${tenant}, ${u!.id}, ${role})`;
      return u!.id as string;
    };
    const users = {
      adminA: await mk("adminA", ta!.id, "admin"),
      techA: await mk("techA", ta!.id, "technicien"),
      financeA: await mk("financeA", ta!.id, "finance"),
      adminB: await mk("adminB", tb!.id, "admin"),
    };
    const [ea] = await tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${ta!.id}, 'KFR', 'Entité FR', 'FR', 'EUR') RETURNING id`;
    const [ea2] = await tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${ta!.id}, 'KDJ', 'Entité DJ', 'DJ', 'DJF') RETURNING id`;
    const [eb] = await tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${tb!.id}, 'BFR', 'Entité B', 'FR', 'EUR') RETURNING id`;
    return { tenantA: ta!.id, tenantB: tb!.id, users, entityA: ea!.id, entityA2: ea2!.id, entityB: eb!.id };
  });
}

export function asUser<T>(userId: string, tenantId: string, fn: (tx: Tx) => Promise<T>) {
  return runAsUser(sql, { userId, tenantId }, fn);
}

export function asSystem<T>(fn: (tx: Tx) => Promise<T>) {
  return runAsSystem(sql, fn);
}
