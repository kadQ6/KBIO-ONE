import "server-only";
import { withSystem } from "@/lib/db";
import { hashPassword, hashToken, isLockedOut, passwordPolicyError, verifyPassword } from "./crypto";

export type LoginResult = { ok: true; userId: string; tenantId: string | null; mfa: boolean } | { ok: false; error: "invalid" | "locked" };

export async function authenticate(email: string, password: string, ip: string | null): Promise<LoginResult> {
  const normalized = email.trim().toLowerCase();
  return withSystem(async (tx) => {
    const [{ count }] = (await tx`
      SELECT count(*)::int AS count FROM login_attempts
      WHERE email = ${normalized} AND NOT success AND created_at > now() - interval '15 minutes'`) as unknown as [{ count: number }];
    if (isLockedOut(count)) return { ok: false, error: "locked" } as const;
    const [u] = await tx`SELECT id, password_hash FROM users WHERE email = ${normalized} AND is_active`;
    const valid = await verifyPassword(password, u?.password_hash);
    await tx`INSERT INTO login_attempts (email, ip, success) VALUES (${normalized}, ${ip}, ${valid})`;
    if (!u || !valid) return { ok: false, error: "invalid" } as const;
    await tx`UPDATE users SET last_login_at = now() WHERE id = ${u.id}`;
    const [m] = await tx`SELECT tenant_id FROM memberships WHERE user_id = ${u.id} AND is_active ORDER BY created_at LIMIT 1`;
    if (!m) return { ok: false, error: "invalid" } as const;
    const [f] = await tx`SELECT 1 FROM user_mfa WHERE user_id = ${u.id} AND enabled_at IS NOT NULL`;
    return { ok: true, userId: u.id as string, tenantId: m.tenant_id as string, mfa: !!f };
  }, "auth");
}

export type InvitationInfo = { id: string; email: string; tenantId: string; tenantName: string; role: string; userExists: boolean };

export async function findInvitation(token: string): Promise<InvitationInfo | null> {
  return withSystem(async (tx) => {
    const [i] = await tx`
      SELECT i.id, i.email, i.tenant_id, t.name AS tenant_name, i.role,
             EXISTS (SELECT 1 FROM users u WHERE u.email = i.email) AS user_exists
      FROM invitations i JOIN tenants t ON t.id = i.tenant_id
      WHERE i.token_hash = ${hashToken(token)} AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()`;
    if (!i) return null;
    return { id: i.id, email: i.email, tenantId: i.tenant_id, tenantName: i.tenant_name, role: i.role, userExists: i.user_exists };
  }, "auth");
}

export type AcceptResult = { ok: true; userId: string; tenantId: string } | { ok: false; error: string };

/**
 * Accepte une invitation. Nouvel utilisateur : crée le compte avec mot de passe.
 * Utilisateur existant : le mot de passe doit correspondre (pas de prise de contrôle de compte).
 */
export async function acceptInvitation(token: string, fullName: string, password: string): Promise<AcceptResult> {
  return withSystem(async (tx) => {
    const [i] = await tx`
      SELECT id, email, tenant_id, role FROM invitations
      WHERE token_hash = ${hashToken(token)} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
      FOR UPDATE`;
    if (!i) return { ok: false, error: "invitation.invalid" } as const;
    const [existing] = await tx`SELECT id, password_hash FROM users WHERE email = ${i.email}`;
    let userId: string;
    if (existing) {
      if (!(await verifyPassword(password, existing.password_hash))) return { ok: false, error: "invitation.wrongPassword" } as const;
      userId = existing.id;
    } else {
      const policy = passwordPolicyError(password);
      if (policy) return { ok: false, error: policy } as const;
      const [u] = await tx`
        INSERT INTO users (email, full_name, password_hash) VALUES (${i.email}, ${fullName.trim()}, ${await hashPassword(password)})
        RETURNING id`;
      userId = u!.id;
    }
    await tx`SELECT set_config('app.user_id', ${userId}, true)`;
    await tx`
      INSERT INTO memberships (tenant_id, user_id, role, created_by) VALUES (${i.tenant_id}, ${userId}, ${i.role}, ${userId})
      ON CONFLICT (tenant_id, user_id) DO UPDATE SET is_active = true, role = EXCLUDED.role`;
    await tx`UPDATE invitations SET accepted_at = now() WHERE id = ${i.id}`;
    return { ok: true, userId, tenantId: i.tenant_id as string };
  }, "auth");
}
