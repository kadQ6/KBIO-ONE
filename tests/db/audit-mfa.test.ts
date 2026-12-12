import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asSystem, createFixture, sql, type Fixture } from "./helpers";

/** Audit 2026-12 — double authentification : limites de tentatives hors connexion et réauthentification récente (0055). */
vi.mock("server-only", () => ({}));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.CONNECTOR_SECRET_KEY ??= randomBytes(32).toString("base64");
const { confirmEnrollment, disableMfa, reauthenticate, regenerateRecovery, beginEnrollment, FactorLockedError } = await import("../../src/lib/auth/mfa");
const { hashPassword } = await import("../../src/lib/auth/crypto");
const { encryptSecret } = await import("../../src/lib/crypto");
const { hotp, newTotpSecret, stepAt, base32Decode } = await import("../../src/lib/auth/totp");

let f: Fixture;
beforeAll(async () => { f = await createFixture(); });
afterAll(async () => { await sql.end(); });

async function account(withMfa: string | null) {
  const email = `mfa-${randomUUID().slice(0, 8)}@exemple.test`;
  const [u] = await asSystem(async (tx) => tx`INSERT INTO users (email, full_name, password_hash) VALUES (${email}, 'MFA', ${await hashPassword("Mot-de-passe-audit-2026")}) RETURNING id`);
  const id = String(u!.id);
  if (withMfa) await asSystem((tx) => tx`INSERT INTO user_mfa (user_id, secret_enc, enabled_at, recovery_hashes) VALUES (${id}, ${encryptSecret(withMfa)}, now(), '{}')`);
  const [s] = await asSystem((tx) => tx`INSERT INTO sessions (user_id, token_hash, expires_at, authenticated_at)
    VALUES (${id}, ${randomUUID()}, now() + interval '1 day', now() - interval '1 hour') RETURNING id`);
  return { id, email, session: String(s!.id) };
}
const failures = async (email: string) => Number((await asSystem((tx) => tx`SELECT count(*)::int AS n FROM login_attempts WHERE email = ${email} AND NOT success`))[0]!.n);

describe("audit 2026-12 : double authentification", () => {
  it("codes faux à la désactivation / régénération : journalisés, blocage après 5 échecs même avec le bon code", async () => {
    const secret = newTotpSecret();
    const a = await account(secret);
    for (let i = 0; i < 5; i++) expect(await disableMfa(a.id, "000000")).toBe(false);
    expect(await failures(a.email)).toBe(5);
    const good = String(hotp(base32Decode(secret), stepAt(Date.now()))).padStart(6, "0");
    await expect(regenerateRecovery(a.id, good)).rejects.toBeInstanceOf(FactorLockedError);
    const [m] = await asSystem((tx) => tx`SELECT enabled_at FROM user_mfa WHERE user_id = ${a.id}`);
    expect(m!.enabled_at).not.toBeNull();
  });

  it("enrôlement : codes faux comptés et bloqués", async () => {
    const a = await account(null);
    await beginEnrollment(a.id);
    for (let i = 0; i < 5; i++) expect(await confirmEnrollment(a.id, a.session, "123456")).toBeNull();
    await expect(confirmEnrollment(a.id, a.session, "123456")).rejects.toBeInstanceOf(FactorLockedError);
  });

  it("réauthentification : mot de passe exact = preuve d'identité renouvelée ; faux = refusé, compté, puis bloqué", async () => {
    const a = await account(null);
    const fresh = async () => Boolean((await asSystem((tx) => tx`SELECT authenticated_at > now() - interval '10 minutes' AS r FROM sessions WHERE id = ${a.session}`))[0]!.r);
    expect(await fresh()).toBe(false);
    expect(await reauthenticate(a.id, a.session, "mauvais", null)).toBe(false);
    expect(await fresh()).toBe(false);
    expect(await reauthenticate(a.id, a.session, "Mot-de-passe-audit-2026", null)).toBe(true);
    expect(await fresh()).toBe(true);
    // La session d'un autre compte n'est jamais renouvelée
    const b = await account(null);
    expect(await reauthenticate(a.id, b.session, "Mot-de-passe-audit-2026", null)).toBe(true);
    const [other] = await asSystem((tx) => tx`SELECT authenticated_at > now() - interval '10 minutes' AS r FROM sessions WHERE id = ${b.session}`);
    expect(other!.r).toBe(false);
    // 1 échec déjà compté + 4 = 5 : verrouillé
    for (let i = 0; i < 4; i++) expect(await reauthenticate(a.id, a.session, "mauvais", null)).toBe(false);
    await expect(reauthenticate(a.id, a.session, "Mot-de-passe-audit-2026", null)).rejects.toBeInstanceOf(FactorLockedError);
  });
});
