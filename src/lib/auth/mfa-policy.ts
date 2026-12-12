import type { Role } from "./permissions";

/** Rôles tenus d'activer la double authentification : variable MFA_REQUIRED_ROLES (liste séparée par des virgules). */
export function mfaRequiredFor(role: Role, env = process.env.MFA_REQUIRED_ROLES): boolean {
  return (env ?? "").split(",").map((s) => s.trim()).filter(Boolean).includes(role);
}
