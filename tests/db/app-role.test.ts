import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { enableAppLogin } from "../../scripts/app-login-lib";
import { runAsSystem, runAsUser } from "../../src/lib/db/context";
import { createFixture, sql, type Fixture } from "./helpers";

/** Rôle de connexion applicatif (0034, lot D) : non superutilisateur, rien sans SET ROLE, RLS sous app_authenticated. */
let f: Fixture;
let app: postgres.Sql;
beforeAll(async () => {
  f = await createFixture();
  const pw = randomBytes(24).toString("hex");
  await enableAppLogin(sql, pw);
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.username = "kbio_app";
  url.password = pw;
  app = postgres(url.toString(), { max: 2, onnotice: () => {} });
});
afterAll(async () => { await app?.end(); await sql.end(); });

describe("rôle applicatif kbio_app", () => {
  it("n'est ni superutilisateur ni exempté de RLS", async () => {
    const [r] = await app`SELECT current_user AS u, rolsuper, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = current_user`;
    expect(r).toMatchObject({ u: "kbio_app", rolsuper: false, rolbypassrls: false, rolinherit: false });
  });

  it("sans SET ROLE, ne lit aucune donnée", async () => {
    await expect(app`SELECT id FROM tenants LIMIT 1`).rejects.toThrow(/permission denied|does not exist/);
    await expect(app`SELECT id FROM public.users LIMIT 1`).rejects.toThrow(/permission denied/);
  });

  it("sous app_authenticated : RLS (son espace seulement)", async () => {
    const rows = await runAsUser(app, { userId: f.users.adminA, tenantId: f.tenantA }, (tx) => tx`SELECT DISTINCT tenant_id FROM legal_entities`);
    expect(rows.map((r) => r.tenant_id)).toEqual([f.tenantA]);
  });

  it("chemin système : lit tous les espaces, mais aucun DDL ni modification du journal d'audit", async () => {
    const rows = await runAsSystem(app, (tx) => tx`SELECT id FROM tenants WHERE id IN (${f.tenantA}, ${f.tenantB})`);
    expect(rows).toHaveLength(2);
    await expect(runAsSystem(app, (tx) => tx`CREATE TABLE pirate (id int)`)).rejects.toThrow(/permission denied/);
    await expect(runAsSystem(app, (tx) => tx`ALTER TABLE tenants DISABLE ROW LEVEL SECURITY`)).rejects.toThrow(/must be owner/);
    await expect(runAsSystem(app, (tx) => tx`DELETE FROM audit_events`)).rejects.toThrow(/permission denied/);
  });

  it("ne peut prendre ni le propriétaire ni un superutilisateur", async () => {
    await expect(app.begin((tx) => tx`SET LOCAL ROLE kbio_owner`)).rejects.toThrow(/permission denied/);
    await expect(app.begin((tx) => tx`SET LOCAL ROLE postgres`)).rejects.toThrow(/permission denied|does not exist/);
  });

  it("refuse un mot de passe non généré", async () => {
    await expect(enableAppLogin(sql, "x' ; DROP TABLE tenants; --")).rejects.toThrow(/invalide/);
  });
});
