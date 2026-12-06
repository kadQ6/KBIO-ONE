import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let quote: string;

beforeAll(async () => {
  f = await createFixture();
  const opp = randomUUID(), sup = randomUUID();
  quote = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${sup}, ${f.tenantA}, 'Fournisseur comparateur [FICTIF]', '{fournisseur}')`;
  });
  await asUser(f.users.adminA, f.tenantA, async (tx) => {
    await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency) VALUES (${opp}, ${f.tenantA}, 'Comparateur [FICTIF]', ${f.entityA}, 'EUR')`;
    await tx`INSERT INTO supplier_quotes (id, tenant_id, opportunity_id, supplier_org_id, currency) VALUES (${quote}, ${f.tenantA}, ${opp}, ${sup}, 'EUR')`;
  });
});
afterAll(async () => { await sql.end(); });

describe("comparateur d'achats : coûts rendus d'un devis", () => {
  it("valeurs par défaut, saisie par un profil Business, refus des montants négatifs et des autres profils", async () => {
    const read = async () => (await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT acquisition_amount, transport_amount::float8 AS t, options_amount::float8 AS o FROM supplier_quotes WHERE id = ${quote}`))[0]!;
    expect(await read()).toMatchObject({ acquisition_amount: null, t: 0, o: 0 });
    await asUser(f.users.adminA, f.tenantA, (tx) => tx`UPDATE supplier_quotes SET transport_amount = 850.5, options_amount = 120, acquisition_amount = 9800 WHERE id = ${quote}`);
    expect(await read()).toMatchObject({ t: 850.5, o: 120 });
    await expect(asUser(f.users.adminA, f.tenantA, (tx) => tx`UPDATE supplier_quotes SET transport_amount = -1 WHERE id = ${quote}`)).rejects.toThrow();
    // Le technicien ne voit pas le Business : aucune ligne modifiée
    const res = await asUser(f.users.techA, f.tenantA, (tx) => tx`UPDATE supplier_quotes SET transport_amount = 1 WHERE id = ${quote}`);
    expect(res.count).toBe(0);
    // Retour au calcul depuis les lignes
    await asUser(f.users.adminA, f.tenantA, (tx) => tx`UPDATE supplier_quotes SET acquisition_amount = NULL WHERE id = ${quote}`);
    expect((await read()).acquisition_amount).toBeNull();
  });
});
