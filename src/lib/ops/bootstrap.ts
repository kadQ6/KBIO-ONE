import { z } from "zod";
import type { Tx } from "@/lib/db/context";
import { generateToken, hashToken } from "@/lib/auth/crypto";

/**
 * Amorçage d'un espace de production : espace + première entité juridique + invitation administrateur.
 * Aucun mot de passe ne transite par la ligne de commande : l'administrateur choisit le sien via le lien
 * d'invitation (usage unique, durée courte). Refuse d'agir si des espaces existent déjà (sauf autorisation explicite),
 * si l'identifiant d'espace est pris, ou si des données de démonstration sont présentes en production.
 */
export const bootstrapSchema = z.object({
  tenantName: z.string().trim().min(1).max(200),
  slug: z.string().regex(/^[a-z0-9-]{2,50}$/),
  baseCurrency: z.string().regex(/^[A-Z]{3}$/).default("EUR"),
  entityCode: z.string().regex(/^[A-Z0-9_-]{2,20}$/),
  entityName: z.string().trim().min(1).max(200),
  country: z.string().regex(/^[A-Z]{2}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  adminEmail: z.email().max(320).transform((v) => v.toLowerCase()),
  inviteHours: z.coerce.number().int().min(1).max(168).default(24),
  allowAdditionalTenant: z.boolean().default(false),
  production: z.boolean().default(false),
});
export type BootstrapInput = z.input<typeof bootstrapSchema>;

export class BootstrapError extends Error {}

export async function bootstrapTenant(tx: Tx, input: BootstrapInput, appUrl: string) {
  const p = bootstrapSchema.parse(input);
  if (p.production && /@exemple\.test$|@example\.(com|org|net)$/.test(p.adminEmail)) throw new BootstrapError("Adresse de démonstration refusée en production.");
  await tx`SELECT set_config('app.source', 'bootstrap', true)`;
  const [{ n }] = (await tx`SELECT count(*)::int AS n FROM tenants`) as unknown as [{ n: number }];
  if (n > 0 && !p.allowAdditionalTenant) throw new BootstrapError(`${n} espace(s) existe(nt) déjà : amorçage refusé (--allow-additional-tenant pour en créer un autre).`);
  if (p.production) {
    const demo = await tx`SELECT 1 FROM tenants WHERE slug IN ('demo-kbio', 'autre-tenant') OR name LIKE '[FICTIF]%' LIMIT 1`;
    if (demo.length) throw new BootstrapError("Données de démonstration [FICTIF] présentes : base non destinée à la production.");
  }
  if ((await tx`SELECT 1 FROM tenants WHERE slug = ${p.slug}`).length) throw new BootstrapError(`Identifiant d'espace « ${p.slug} » déjà utilisé.`);

  const [t] = await tx`INSERT INTO tenants (name, slug, base_currency) VALUES (${p.tenantName}, ${p.slug}, ${p.baseCurrency}) RETURNING id`;
  const tenantId = String(t!.id);
  await tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${tenantId}, ${p.entityCode}, ${p.entityName}, ${p.country}, ${p.currency})`;
  const token = generateToken();
  await tx`INSERT INTO invitations (tenant_id, email, role, token_hash, expires_at)
           VALUES (${tenantId}, ${p.adminEmail}, 'admin', ${hashToken(token)}, now() + make_interval(hours => ${p.inviteHours}))`;
  return { tenantId, link: `${appUrl.replace(/\/+$/, "")}/invite/${token}`, expiresInHours: p.inviteHours };
}
