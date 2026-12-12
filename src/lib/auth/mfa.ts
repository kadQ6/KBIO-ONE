import "server-only";
import { withSystem, type Tx } from "@/lib/db";
import { decryptSecret, encryptSecret, secretKey } from "@/lib/crypto";
import { generateToken, hashToken } from "./crypto";
import { applyInvitation } from "./login";
import { mfaRequiredFor } from "./mfa-policy";
import { isRole, type Role } from "./permissions";
import { hashRecovery, newRecoveryCodes, newTotpSecret, otpauthUri, verifyTotp } from "./totp";

/**
 * Double authentification TOTP (2026-12-12). Secrets chiffrés par la clé serveur (CONNECTOR_SECRET_KEY) ; tables inaccessibles
 * au rôle applicatif. Obligation par rôle : MFA_REQUIRED_ROLES (ex. « admin,direction,finance »).
 */
export const MFA_COOKIE = "kbio_mfa";
export const CHALLENGE_TTL_MIN = 5;
const MAX_ATTEMPTS = 5;
export const ISSUER = "K'BIO ONE";

export function mfaAvailable(): boolean { return secretKey() !== null; }

export { mfaRequiredFor } from "./mfa-policy";

/** Le second facteur est global au compte : il reste obligatoire si l'un des rôles actifs du compte l'exige, quel que soit l'espace courant. */
export async function mfaRequiredAnywhere(userId: string): Promise<boolean> {
  const rows = await withSystem((tx) => tx`SELECT role FROM memberships WHERE user_id = ${userId} AND is_active`, "auth");
  return rows.some((r) => isRole(String(r.role)) && mfaRequiredFor(r.role as Role));
}

async function checkFactor(tx: Tx, userId: string, code: string): Promise<boolean> {
  const [m] = await tx`SELECT secret_enc, last_step, recovery_hashes FROM user_mfa WHERE user_id = ${userId} AND enabled_at IS NOT NULL FOR UPDATE`;
  if (!m) return false;
  const step = verifyTotp(decryptSecret(String(m.secret_enc)), code, Date.now(), m.last_step === null ? null : Number(m.last_step));
  if (step !== null) {
    await tx`UPDATE user_mfa SET last_step = ${step}, updated_at = now() WHERE user_id = ${userId}`;
    return true;
  }
  // Code de secours : usage unique
  const h = hashRecovery(code);
  if ((m.recovery_hashes as string[]).includes(h)) {
    await tx`UPDATE user_mfa SET recovery_hashes = array_remove(recovery_hashes, ${h}), updated_at = now() WHERE user_id = ${userId}`;
    return true;
  }
  return false;
}

export async function mfaEnabled(tx: Tx, userId: string): Promise<boolean> {
  const [m] = await tx`SELECT 1 FROM user_mfa WHERE user_id = ${userId} AND enabled_at IS NOT NULL`;
  return !!m;
}

/** Après un mot de passe valide : défi à usage unique (5 min). */
export async function startChallenge(userId: string, tenantId: string | null, invitationId: string | null = null): Promise<string> {
  const token = generateToken();
  await withSystem(async (tx) => {
    await tx`DELETE FROM mfa_challenges WHERE user_id = ${userId} OR expires_at < now()`;
    await tx`INSERT INTO mfa_challenges (token_hash, user_id, tenant_id, invitation_id, expires_at)
      VALUES (${hashToken(token)}, ${userId}, ${tenantId}, ${invitationId}, now() + make_interval(mins => ${CHALLENGE_TTL_MIN}))`;
  }, "auth");
  return token;
}

export type ChallengeResult = { ok: true; userId: string; tenantId: string | null } | { ok: false; error: "invalid" | "expired" };

export async function completeChallenge(token: string, code: string, ip: string | null): Promise<ChallengeResult> {
  return withSystem(async (tx) => {
    const [c] = await tx`SELECT c.id, c.user_id, c.tenant_id, c.invitation_id, c.attempts, c.expires_at > now() AS live, u.email
      FROM mfa_challenges c JOIN users u ON u.id = c.user_id AND u.is_active WHERE c.token_hash = ${hashToken(token)} FOR UPDATE OF c`;
    if (!c || !c.live || Number(c.attempts) >= MAX_ATTEMPTS) {
      if (c) await tx`DELETE FROM mfa_challenges WHERE id = ${c.id}`;
      return { ok: false, error: "expired" } as const;
    }
    const ok = await checkFactor(tx, String(c.user_id), code);
    // Les échecs comptent dans le verrouillage du compte (même compteur que le mot de passe)
    await tx`INSERT INTO login_attempts (email, ip, success) VALUES (${c.email}, ${ip}, ${ok})`;
    if (!ok) {
      await tx`UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = ${c.id}`;
      return { ok: false, error: "invalid" } as const;
    }
    await tx`DELETE FROM mfa_challenges WHERE id = ${c.id}`;
    // Invitation acceptée par un compte protégé : l'adhésion n'est créée qu'après le second facteur
    if (c.invitation_id && !(await applyInvitation(tx, String(c.invitation_id), String(c.user_id)))) return { ok: false, error: "expired" } as const;
    return { ok: true, userId: String(c.user_id), tenantId: (c.tenant_id as string | null) ?? null };
  }, "auth");
}

export type MfaStatus = { enabled: boolean; enabledAt: string | null; recoveryLeft: number; pending: { secret: string; uri: string } | null };

export async function mfaStatus(userId: string, email: string): Promise<MfaStatus> {
  return withSystem(async (tx) => {
    const [m] = await tx`SELECT enabled_at, pending_enc, cardinality(recovery_hashes) AS n FROM user_mfa WHERE user_id = ${userId}`;
    const pendingSecret = m?.pending_enc && mfaAvailable() ? decryptSecret(String(m.pending_enc)) : null;
    return {
      enabled: !!m?.enabled_at, enabledAt: m?.enabled_at ? new Date(String(m.enabled_at)).toISOString() : null, recoveryLeft: Number(m?.n ?? 0),
      pending: pendingSecret ? { secret: pendingSecret, uri: otpauthUri(ISSUER, email, pendingSecret) } : null,
    };
  }, "auth");
}

/** Prépare l'enrôlement : nouveau secret en attente de confirmation par un premier code. */
export async function beginEnrollment(userId: string): Promise<void> {
  const enc = encryptSecret(newTotpSecret());
  await withSystem((tx) => tx`INSERT INTO user_mfa (user_id, pending_enc) VALUES (${userId}, ${enc})
    ON CONFLICT (user_id) DO UPDATE SET pending_enc = EXCLUDED.pending_enc, updated_at = now()`, "auth");
}

/** Confirme l'enrôlement avec un code de l'application ; renvoie les codes de secours (affichés une seule fois). */
export async function confirmEnrollment(userId: string, sessionId: string, code: string): Promise<string[] | null> {
  return withSystem(async (tx) => {
    const [m] = await tx`SELECT pending_enc FROM user_mfa WHERE user_id = ${userId} AND pending_enc IS NOT NULL FOR UPDATE`;
    if (!m) return null;
    const secret = decryptSecret(String(m.pending_enc));
    const step = verifyTotp(secret, code, Date.now(), null);
    if (step === null) return null;
    const codes = newRecoveryCodes();
    await tx`UPDATE user_mfa SET secret_enc = ${String(m.pending_enc)}, pending_enc = NULL, enabled_at = now(), last_step = ${step},
      recovery_hashes = ${codes.map(hashRecovery)}, updated_at = now() WHERE user_id = ${userId}`;
    // Les autres sessions ouvertes (sans second facteur) sont fermées
    await tx`DELETE FROM sessions WHERE user_id = ${userId} AND id <> ${sessionId}`;
    return codes;
  }, "auth");
}

/** Action sensible protégée par un code valide (désactivation, nouveaux codes de secours). */
export async function withVerifiedFactor<T>(userId: string, code: string, fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  return withSystem(async (tx) => (await checkFactor(tx, userId, code)) ? fn(tx) : null, "auth");
}

export async function disableMfa(userId: string, code: string): Promise<boolean> {
  return (await withVerifiedFactor(userId, code, async (tx) => { await tx`DELETE FROM user_mfa WHERE user_id = ${userId}`; return true; })) ?? false;
}

export async function regenerateRecovery(userId: string, code: string): Promise<string[] | null> {
  return withVerifiedFactor(userId, code, async (tx) => {
    const codes = newRecoveryCodes();
    await tx`UPDATE user_mfa SET recovery_hashes = ${codes.map(hashRecovery)}, updated_at = now() WHERE user_id = ${userId}`;
    return codes;
  });
}

/**
 * Réinitialisation par un administrateur (téléphone perdu). Le second facteur est global au compte : l'administrateur doit
 * être administrateur actif de TOUS les espaces auxquels le membre appartient (sinon l'administrateur d'un espace
 * pourrait affaiblir un compte d'un autre espace). Sessions du membre fermées.
 */
export async function adminResetMfa(adminUserId: string, tenantId: string, targetUserId: string): Promise<boolean> {
  return withSystem(async (tx) => {
    const [m] = await tx`SELECT 1 FROM memberships WHERE tenant_id = ${tenantId} AND user_id = ${targetUserId} AND is_active`;
    if (!m) return false;
    const [foreign] = await tx`
      SELECT 1 FROM memberships t WHERE t.user_id = ${targetUserId}
        AND NOT EXISTS (SELECT 1 FROM memberships a WHERE a.tenant_id = t.tenant_id AND a.user_id = ${adminUserId} AND a.is_active AND a.role = 'admin')`;
    if (foreign) return false;
    await tx`DELETE FROM user_mfa WHERE user_id = ${targetUserId}`;
    await tx`DELETE FROM sessions WHERE user_id = ${targetUserId}`;
    return true;
  }, "auth");
}
