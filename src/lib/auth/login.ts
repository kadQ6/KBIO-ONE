import "server-only";
import { withSystem, type Tx } from "@/lib/db";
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

export type InvitationInfo = { id: string; email: string; tenantId: string; tenantName: string; role: string };

/** L'existence d'un compte pour l'adresse invitée n'est pas révélée (le lien est visible de l'administrateur qui invite). */
export async function findInvitation(token: string): Promise<InvitationInfo | null> {
  return withSystem(async (tx) => {
    const [i] = await tx`
      SELECT i.id, i.email, i.tenant_id, t.name AS tenant_name, i.role
      FROM invitations i JOIN tenants t ON t.id = i.tenant_id
      WHERE i.token_hash = ${hashToken(token)} AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()`;
    if (!i) return null;
    return { id: i.id, email: i.email, tenantId: i.tenant_id, tenantName: i.tenant_name, role: i.role };
  }, "auth");
}

export type AcceptResult =
  | { ok: true; userId: string; tenantId: string; mfa: false }
  | { ok: true; userId: string; tenantId: string; mfa: true; invitationId: string }
  | { ok: false; error: string };

/** Adhésion effective (après mot de passe, et après le code MFA le cas échéant). */
export async function applyInvitation(tx: Tx, invitationId: string, userId: string): Promise<string | null> {
  const [i] = await tx`
    SELECT id, tenant_id, role FROM invitations
    WHERE id = ${invitationId} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`;
  if (!i) return null;
  await tx`SELECT set_config('app.user_id', ${userId}, true)`;
  await tx`
    INSERT INTO memberships (tenant_id, user_id, role, created_by) VALUES (${i.tenant_id}, ${userId}, ${i.role}, ${userId})
    ON CONFLICT (tenant_id, user_id) DO UPDATE SET is_active = true, role = EXCLUDED.role`;
  await tx`UPDATE invitations SET accepted_at = now() WHERE id = ${i.id}`;
  return i.tenant_id as string;
}

/**
 * Accepte une invitation. Nouvel utilisateur : crée le compte avec mot de passe.
 * Utilisateur existant : mêmes garde-fous qu'une connexion — verrouillage après 5 échecs, échecs journalisés,
 * et second facteur exigé si le compte l'a activé (l'adhésion n'est alors créée qu'après le code).
 */
export async function acceptInvitation(token: string, fullName: string, password: string, ip: string | null = null): Promise<AcceptResult> {
  return withSystem(async (tx) => {
    const [i] = await tx`
      SELECT id, email, tenant_id, role FROM invitations
      WHERE token_hash = ${hashToken(token)} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
      FOR UPDATE`;
    if (!i) return { ok: false, error: "invitation.invalid" } as const;
    const [existing] = await tx`SELECT id, password_hash, is_active FROM users WHERE email = ${i.email}`;
    if (existing) {
      const [{ count }] = (await tx`
        SELECT count(*)::int AS count FROM login_attempts
        WHERE email = ${i.email} AND NOT success AND created_at > now() - interval '15 minutes'`) as unknown as [{ count: number }];
      if (isLockedOut(count)) return { ok: false, error: "invitation.locked" } as const;
      const valid = existing.is_active && (await verifyPassword(password, existing.password_hash));
      await tx`INSERT INTO login_attempts (email, ip, success) VALUES (${i.email}, ${ip}, ${valid})`;
      if (!valid) return { ok: false, error: "invitation.wrongPassword" } as const;
      const userId = existing.id as string;
      const [f] = await tx`SELECT 1 FROM user_mfa WHERE user_id = ${userId} AND enabled_at IS NOT NULL`;
      if (f) return { ok: true, userId, tenantId: i.tenant_id as string, mfa: true, invitationId: i.id as string } as const;
      await applyInvitation(tx, i.id as string, userId);
      return { ok: true, userId, tenantId: i.tenant_id as string, mfa: false } as const;
    }
    const policy = passwordPolicyError(password);
    if (policy) return { ok: false, error: policy } as const;
    const [u] = await tx`
      INSERT INTO users (email, full_name, password_hash) VALUES (${i.email}, ${fullName.trim()}, ${await hashPassword(password)})
      RETURNING id`;
    const userId = u!.id as string;
    await applyInvitation(tx, i.id as string, userId);
    return { ok: true, userId, tenantId: i.tenant_id as string, mfa: false } as const;
  }, "auth");
}
