import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bootstrapTenant, type BootstrapInput } from "../../src/lib/ops/bootstrap";
import { asSystem, sql } from "./helpers";

vi.mock("server-only", () => ({}));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { acceptInvitation, authenticate } = await import("../../src/lib/auth/login");
afterAll(async () => { await sql.end(); });

const base = (over: Partial<BootstrapInput> = {}): BootstrapInput => {
  const n = randomUUID().slice(0, 8);
  return { tenantName: "K'BIO Test", slug: `kbio-${n}`, entityCode: "KBIO-FR", entityName: "K'BIO Ingénierie", country: "FR", currency: "EUR",
    adminEmail: `Admin-${n}@kbio.test`, allowAdditionalTenant: true, ...over };
};

describe("amorçage d'un espace", () => {
  it("crée espace + entité + invitation admin ; l'admin choisit son mot de passe ; lien à usage unique", async () => {
    const input = base();
    const r = await asSystem((tx) => bootstrapTenant(tx, input, "https://one.exemple.test/"));
    expect(r.link).toMatch(/^https:\/\/one\.exemple\.test\/invite\/[A-Za-z0-9_-]{20,}$/);
    const token = r.link.split("/").pop()!;
    const [inv] = await asSystem((tx) => tx`SELECT email, role, token_hash, expires_at > now() + interval '23 hours' AS ok FROM invitations WHERE tenant_id = ${r.tenantId}`);
    expect(inv).toMatchObject({ email: String(input.adminEmail).toLowerCase(), role: "admin", ok: true });
    expect(inv!.token_hash).not.toContain(token); // seul le haché est stocké
    expect(await asSystem((tx) => tx`SELECT code FROM legal_entities WHERE tenant_id = ${r.tenantId}`)).toEqual([{ code: "KBIO-FR" }]);
    const [audit] = await asSystem((tx) => tx`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = ${r.tenantId} AND source = 'bootstrap'`);
    expect(audit!.n).toBeGreaterThan(0);

    expect(await acceptInvitation(token, "Admin Réel", "court")).toMatchObject({ ok: false });
    const ok = await acceptInvitation(token, "Admin Réel", "Un-mot-de-passe-solide-2026");
    expect(ok).toMatchObject({ ok: true, tenantId: r.tenantId });
    expect(await acceptInvitation(token, "Admin Réel", "Un-mot-de-passe-solide-2026")).toMatchObject({ ok: false, error: "invitation.invalid" });
    const [m] = await asSystem((tx) => tx`SELECT role FROM memberships WHERE tenant_id = ${r.tenantId}`);
    expect(m!.role).toBe("admin");
    const login = await authenticate(String(input.adminEmail), "Un-mot-de-passe-solide-2026", "127.0.0.1");
    expect(login).toMatchObject({ ok: true });
  });

  it("refus : espaces existants sans autorisation, identifiant pris, données [FICTIF] ou adresse de démo en production, paramètres invalides", async () => {
    await expect(asSystem((tx) => bootstrapTenant(tx, base({ allowAdditionalTenant: false }), "https://x"))).rejects.toThrow(/existe/);
    const first = base();
    await asSystem((tx) => bootstrapTenant(tx, first, "https://x"));
    await expect(asSystem((tx) => bootstrapTenant(tx, base({ slug: first.slug }), "https://x"))).rejects.toThrow(/déjà utilisé/);
    await asSystem((tx) => tx`INSERT INTO tenants (name, slug) VALUES ('[FICTIF] démo', ${`fictif-${randomUUID().slice(0, 8)}`})`);
    await expect(asSystem((tx) => bootstrapTenant(tx, base({ production: true }), "https://x"))).rejects.toThrow(/FICTIF/);
    await expect(asSystem((tx) => bootstrapTenant(tx, base({ production: true, adminEmail: "a@exemple.test" }), "https://x"))).rejects.toThrow(/démonstration/);
    await expect(asSystem((tx) => bootstrapTenant(tx, base({ entityCode: "minuscule" }), "https://x"))).rejects.toThrow();
  });
});
