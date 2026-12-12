import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
beforeAll(async () => { f = await createFixture(); });
afterAll(async () => { await sql.end(); });

describe("double authentification : secrets hors de portée du rôle applicatif", () => {
  it("user_mfa et mfa_challenges illisibles et non modifiables sous RLS, même par un administrateur", async () => {
    await asSystem((tx) => tx`INSERT INTO user_mfa (user_id, secret_enc, enabled_at) VALUES (${f.users.adminA}, 'v1.x.y.z', now()) ON CONFLICT (user_id) DO NOTHING`);
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT * FROM user_mfa`)).rejects.toThrow(/permission/);
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => tx`DELETE FROM user_mfa`)).rejects.toThrow(/permission/);
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT * FROM mfa_challenges`)).rejects.toThrow(/permission/);
    // Cohérence : secret présent ⇔ activée
    await expect(asSystem((tx) => tx`INSERT INTO user_mfa (user_id, secret_enc) VALUES (${f.users.techA}, 'v1.x.y.z')`)).rejects.toThrow(/check/);
  });
});
