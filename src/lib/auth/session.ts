import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { withSystem, withUser, type Tx } from "@/lib/db";
import { requestTimeZone } from "@/lib/time/server";
import { generateToken, hashToken } from "./crypto";
import { can, isRole, type Capability, type Role } from "./permissions";
import { mfaRequiredFor } from "./mfa-policy";

export const SESSION_COOKIE = "kbio_session";

export interface MembershipSummary {
  tenantId: string;
  tenantName: string;
  role: Role;
}

export interface CurrentUser {
  sessionId: string;
  userId: string;
  email: string;
  fullName: string;
  locale: string;
  tenantId: string;
  tenantName: string;
  role: Role;
  memberships: MembershipSummary[];
  /** Double authentification activée ; obligation selon le rôle (MFA_REQUIRED_ROLES) */
  mfaEnabled: boolean;
  mfaRequired: boolean;
  /** Audit 2026-12 : preuve d'identité (connexion, second facteur, mot de passe) de moins de REAUTH_WINDOW_MIN minutes. */
  recentAuth: boolean;
}

export const REAUTH_WINDOW_MIN = 10;

function ttlHours(): number {
  const v = Number(process.env.SESSION_TTL_HOURS ?? 168);
  return Number.isFinite(v) && v > 0 ? v : 168;
}

export async function createSession(userId: string, tenantId: string | null): Promise<void> {
  const token = generateToken();
  const expires = new Date(Date.now() + ttlHours() * 3600_000);
  const ua = (await headers()).get("user-agent")?.slice(0, 300) ?? null;
  await withSystem((tx) => tx`
    INSERT INTO sessions (user_id, token_hash, tenant_id, expires_at, user_agent)
    VALUES (${userId}, ${hashToken(token)}, ${tenantId}, ${expires}, ${ua})`, "auth");
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires,
  });
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await withSystem((tx) => tx`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`, "auth");
  store.delete(SESSION_COOKIE);
}

/** Résout la session courante (mise en cache par requête). Ne lève pas. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return withSystem(async (tx) => {
    const [s] = await tx`
      SELECT s.id, s.user_id, s.tenant_id, u.email, u.full_name, u.locale, EXISTS (SELECT 1 FROM user_mfa m WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL) AS mfa,
        s.authenticated_at > now() - make_interval(mins => ${REAUTH_WINDOW_MIN}) AS recent
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ${hashToken(token)} AND s.expires_at > now() AND u.is_active`;
    if (!s) return null;
    const ms = await tx`
      SELECT m.tenant_id, t.name, m.role FROM memberships m JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = ${s.user_id} AND m.is_active ORDER BY t.name`;
    const memberships: MembershipSummary[] = ms
      .filter((m) => isRole(m.role))
      .map((m) => ({ tenantId: m.tenant_id, tenantName: m.name, role: m.role as Role }));
    const active = memberships.find((m) => m.tenantId === s.tenant_id) ?? memberships[0];
    if (!active) return null;
    await tx`UPDATE sessions SET last_seen_at = now() WHERE id = ${s.id} AND last_seen_at < now() - interval '5 minutes'`;
    return {
      sessionId: s.id, userId: s.user_id, email: s.email, fullName: s.full_name, locale: s.locale,
      tenantId: active.tenantId, tenantName: active.tenantName, role: active.role, memberships,
      mfaEnabled: !!s.mfa, mfaRequired: mfaRequiredFor(active.role), recentAuth: !!s.recent,
    };
  }, "auth");
});

/** Exige une session valide ; redirige vers /login sinon, et vers l'activation de la double authentification si le rôle l'exige. */
export async function requireUser(): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  if (u.mfaRequired && !u.mfaEnabled) redirect("/account/security?required=1");
  return u;
}

export class ForbiddenError extends Error {
  constructor(public capability: string) { super(`Accès refusé : ${capability}`); }
}

/** Exige une capacité ; à utiliser dans chaque Server Action / page protégée. */
export async function requireCapability(capability: Capability): Promise<CurrentUser> {
  const u = await requireUser();
  if (!can(u.role, capability)) throw new ForbiddenError(capability);
  return u;
}

/** Exécute une requête métier sous RLS pour l'utilisateur courant. */
export async function dbAsCurrentUser<T>(fn: (tx: Tx, user: CurrentUser) => Promise<T>): Promise<T> {
  const u = await requireUser();
  return withUser({ userId: u.userId, tenantId: u.tenantId, timeZone: await requestTimeZone() }, (tx) => fn(tx, u));
}

export async function switchTenant(tenantId: string): Promise<boolean> {
  const u = await requireUser();
  if (!u.memberships.some((m) => m.tenantId === tenantId)) return false;
  await withSystem((tx) => tx`UPDATE sessions SET tenant_id = ${tenantId} WHERE id = ${u.sessionId}`, "auth");
  return true;
}
