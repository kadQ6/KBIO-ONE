import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

/** Matrice de conformité d'AO (migration 0041) : périmètre Business, numérotation, lien unique au besoin. */
let f: Fixture;
let opp: string, req: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });
beforeAll(async () => {
  f = await createFixture();
  opp = randomUUID(); req = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency) VALUES (${opp}, ${f.tenantA}, '[FICTIF] AO matrice', ${f.entityA}, 'EUR')`;
    await tx`INSERT INTO requirements (id, tenant_id, opportunity_id, line_no, designation, quantity) VALUES (${req}, ${f.tenantA}, ${opp}, 1, '[FICTIF] Moniteur', 2)`;
  });
});

describe("matrice de conformité", () => {
  it("Business écrit ; technicien et autre espace n'y accèdent pas", async () => {
    await A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, eliminatory)
      VALUES (${f.tenantA}, ${opp}, 'administratif', 1, 'Attestation fiscale [FICTIF]', true)`);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM tender_compliance WHERE opportunity_id = ${opp}`)).length).toBe(0);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement)
      VALUES (${f.tenantA}, ${opp}, 'technique', 1, 'x')`)).rejects.toThrow(/row-level security/);
    expect((await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM tender_compliance WHERE opportunity_id = ${opp}`)).length).toBe(0);
  });

  it("numéro unique par catégorie ; une ligne de besoin reprise une seule fois ; statut contrôlé", async () => {
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement)
      VALUES (${f.tenantA}, ${opp}, 'administratif', 1, 'doublon')`)).rejects.toThrow(/duplicate|unique/i);
    await A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, requirement_id)
      VALUES (${f.tenantA}, ${opp}, 'technique', 1, 'Moniteur', ${req})`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, requirement_id)
      VALUES (${f.tenantA}, ${opp}, 'technique', 2, 'Moniteur bis', ${req})`)).rejects.toThrow(/duplicate|unique/i);
    await expect(A(f.users.adminA, (tx) => tx`UPDATE tender_compliance SET status = 'ok' WHERE opportunity_id = ${opp}`)).rejects.toThrow(/check/i);
  });
});
