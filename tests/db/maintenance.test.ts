import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asSystem, createFixture, sql, type Fixture } from "./helpers";

vi.mock("server-only", () => ({}));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { runMaintenance, retention } = await import("../../src/lib/ops/maintenance");
const { cronAuthorized } = await import("../../src/lib/ops/cron-auth");

let f: Fixture;
const mail = `purge-${randomUUID()}@exemple.test`;
beforeAll(async () => { f = await createFixture(); });
afterAll(async () => { await sql.end(); });

describe("maintenance planifiée", () => {
  it("purge uniquement les données techniques expirées au-delà de la rétention", async () => {
    await asSystem(async (tx) => {
      await tx`INSERT INTO login_attempts (email, success, created_at) VALUES (${mail}, false, now() - interval '40 days'), (${mail}, false, now())`;
      await tx`INSERT INTO sessions (token_hash, user_id, tenant_id, expires_at) VALUES (${"old" + mail}, ${f.users.adminA}, ${f.tenantA}, now() - interval '10 days'),
        (${"live" + mail}, ${f.users.adminA}, ${f.tenantA}, now() + interval '1 day')`;
    });
    const r = await runMaintenance();
    expect(r.loginAttempts).toBeGreaterThanOrEqual(1);
    expect(r.sessions).toBeGreaterThanOrEqual(1);
    const left = await asSystem((tx) => tx`SELECT count(*)::int AS n FROM login_attempts WHERE email = ${mail}`);
    expect(left[0]!.n).toBe(1);
    const sess = await asSystem((tx) => tx`SELECT token_hash FROM sessions WHERE token_hash LIKE ${"%" + mail}`);
    expect(sess.map((s) => s.token_hash)).toEqual(["live" + mail]);
  });

  it("rétention configurable, valeurs invalides ignorées", () => {
    process.env.RETENTION_LOGIN_ATTEMPTS_DAYS = "3"; process.env.RETENTION_SESSIONS_DAYS = "-1";
    expect(retention()).toMatchObject({ loginAttempts: 3, expiredSessions: 7 });
    delete process.env.RETENTION_LOGIN_ATTEMPTS_DAYS; delete process.env.RETENTION_SESSIONS_DAYS;
  });

  it("cron : refusé sans secret configuré, mauvais secret ou secret trop court", () => {
    delete process.env.CRON_SECRET;
    expect(cronAuthorized("Bearer x")).toBe(false);
    process.env.CRON_SECRET = "court";
    expect(cronAuthorized("Bearer court")).toBe(false);
    process.env.CRON_SECRET = "secret-de-test-suffisamment-long";
    expect(cronAuthorized("Bearer mauvais")).toBe(false);
    expect(cronAuthorized(null)).toBe(false);
    expect(cronAuthorized("Bearer secret-de-test-suffisamment-long")).toBe(true);
    delete process.env.CRON_SECRET;
  });
});
