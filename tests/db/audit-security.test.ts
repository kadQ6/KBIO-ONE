import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asSystem, createFixture, sql, type Fixture } from "./helpers";

vi.mock("server-only", () => ({}));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.CONNECTOR_SECRET_KEY ??= randomBytes(32).toString("base64");
const { acceptInvitation } = await import("../../src/lib/auth/login");
const { adminResetMfa, completeChallenge, startChallenge } = await import("../../src/lib/auth/mfa");
const { hashPassword, hashToken, verifyPassword } = await import("../../src/lib/auth/crypto");
const { encryptSecret } = await import("../../src/lib/crypto");
const { base32Decode, hotp, newTotpSecret, stepAt } = await import("../../src/lib/auth/totp");

let f: Fixture;
beforeAll(async () => { f = await createFixture(); });
afterAll(async () => { await sql.end(); });

async function existingUser(withMfa: string | null) {
  const email = `cible-${randomUUID().slice(0, 8)}@exemple.test`;
  const hash = await hashPassword("Mot-de-passe-cible-2026");
  const [u] = await asSystem((tx) => tx`INSERT INTO users (email, full_name, password_hash) VALUES (${email}, 'Cible', ${hash}) RETURNING id`);
  if (withMfa) await asSystem((tx) => tx`INSERT INTO user_mfa (user_id, secret_enc, enabled_at) VALUES (${u!.id}, ${encryptSecret(withMfa)}, now())`);
  return { id: String(u!.id), email };
}
async function invite(email: string, tenantId: string) {
  const token = randomBytes(24).toString("base64url");
  await asSystem((tx) => tx`INSERT INTO invitations (tenant_id, email, role, token_hash, expires_at) VALUES (${tenantId}, ${email}, 'admin', ${hashToken(token)}, now() + interval '1 day')`);
  return token;
}
const member = (tenantId: string, userId: string) => asSystem((tx) => tx`SELECT 1 FROM memberships WHERE tenant_id = ${tenantId} AND user_id = ${userId}`);

describe("audit sécurité : acceptation d'invitation par un compte existant", () => {
  it("échecs journalisés et verrouillage après 5 essais (plus de devinette illimitée)", async () => {
    const u = await existingUser(null);
    const token = await invite(u.email, f.tenantB);
    for (let k = 0; k < 5; k++) expect(await acceptInvitation(token, "x", "mauvais")).toMatchObject({ ok: false, error: "invitation.wrongPassword" });
    // Même le bon mot de passe est refusé pendant le verrouillage
    expect(await acceptInvitation(token, "x", "Mot-de-passe-cible-2026")).toMatchObject({ ok: false, error: "invitation.locked" });
    expect(await member(f.tenantB, u.id)).toHaveLength(0);
  });

  it("compte protégé par la MFA : ni adhésion ni session sans le second facteur", async () => {
    const secret = newTotpSecret();
    const u = await existingUser(secret);
    const token = await invite(u.email, f.tenantB);
    const r = await acceptInvitation(token, "x", "Mot-de-passe-cible-2026");
    expect(r).toMatchObject({ ok: true, mfa: true });
    expect(await member(f.tenantB, u.id)).toHaveLength(0);
    if (!r.ok || !r.mfa) throw new Error("attendu : défi MFA");
    const challenge = await startChallenge(r.userId, r.tenantId, r.invitationId);
    expect(await completeChallenge(challenge, "000000", null)).toMatchObject({ ok: false });
    expect(await member(f.tenantB, u.id)).toHaveLength(0);
    const code = hotp(base32Decode(secret), stepAt(Date.now()));
    expect(await completeChallenge(challenge, code, null)).toMatchObject({ ok: true, userId: u.id, tenantId: f.tenantB });
    expect(await member(f.tenantB, u.id)).toHaveLength(1);
    const [inv] = await asSystem((tx) => tx`SELECT accepted_at IS NOT NULL AS done FROM invitations WHERE token_hash = ${hashToken(token)}`);
    expect(inv!.done).toBe(true);
  });

  it("compte inconnu : la vérification coûte le même calcul (pas d'énumération par le temps)", async () => {
    const t0 = performance.now(); await verifyPassword("x", null); const unknown = performance.now() - t0;
    const h = await hashPassword("y");
    const t1 = performance.now(); await verifyPassword("x", h); const known = performance.now() - t1;
    expect(unknown).toBeGreaterThan(known * 0.4);
  });
});

describe("audit sécurité : réinitialisation MFA par un administrateur", () => {
  it("refusée si le membre appartient à un autre espace où l'administrateur n'est pas administrateur", async () => {
    const u = await existingUser(newTotpSecret());
    await asSystem((tx) => tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u.id}, 'technicien'), (${f.tenantB}, ${u.id}, 'admin')`);
    expect(await adminResetMfa(f.users.adminA, f.tenantA, u.id)).toBe(false);
    const [still] = await asSystem((tx) => tx`SELECT 1 FROM user_mfa WHERE user_id = ${u.id}`);
    expect(still).toBeDefined();
    // Membre du seul espace A : autorisée
    const v = await existingUser(newTotpSecret());
    await asSystem((tx) => tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${v.id}, 'technicien')`);
    expect(await adminResetMfa(f.users.adminA, f.tenantA, v.id)).toBe(true);
  });
});
