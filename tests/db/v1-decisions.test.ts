import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let project: string;
let supplier: string;
let client: string;
let supInv: string;
let cliInv: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); supplier = randomUUID(); client = randomUUID(); supInv = randomUUID(); cliInv = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${supplier}, ${f.tenantA}, 'Fournisseur [FICTIF]', '{fournisseur}'), (${client}, ${f.tenantA}, 'Client [FICTIF]', '{client}')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"V1-" + randomUUID().slice(0, 6).toUpperCase()}, 'Décisions V1', ${f.entityA}, 'vente', 'EUR')`;
  });
  await A(f.users.financeA, async (tx) => {
    await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht, tax_amount, status)
      VALUES (${supInv}, ${f.tenantA}, ${project}, 'fournisseur', ${supplier}, ${"FF-" + randomUUID().slice(0, 6)}, '2026-06-15', 'EUR', 1000, 200, 'validee')`;
    await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht, tax_amount, status)
      VALUES (${cliInv}, ${f.tenantA}, ${project}, 'client', ${client}, ${"FC-" + randomUUID().slice(0, 6)}, '2026-06-15', 'EUR', 1000, 200, 'validee')`;
  });
});
afterAll(async () => { await sql.end(); });

describe("probabilité par défaut selon l'étape", () => {
  it("défaut à la création, suit l'étape, conserve une saisie manuelle, 0 si perdue", async () => {
    const o = randomUUID();
    await A(f.users.adminA, async (tx) => {
      await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency) VALUES (${o}, ${f.tenantA}, 'Opp [FICTIF]', ${f.entityA}, 'EUR')`;
    });
    const p = async () => (await A(f.users.adminA, (tx) => tx`SELECT probability FROM opportunities WHERE id = ${o}`))[0]!.probability;
    expect(await p()).toBe(10);
    await A(f.users.adminA, (tx) => tx`UPDATE opportunities SET stage = 'qualifie' WHERE id = ${o}`);
    expect(await p()).toBe(25);
    await A(f.users.adminA, (tx) => tx`UPDATE opportunities SET probability = 60 WHERE id = ${o}`);
    await A(f.users.adminA, (tx) => tx`UPDATE opportunities SET stage = 'go_nogo' WHERE id = ${o}`);
    expect(await p()).toBe(60);
    await A(f.users.adminA, async (tx) => {
      await tx`SELECT set_config('app.reason', 'Budget non financé', true)`;
      await tx`UPDATE opportunities SET stage = 'abandonne' WHERE id = ${o}`;
    });
    expect(await p()).toBe(0);
  });

  it("une probabilité fournie à la création est conservée", async () => {
    const o = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency, probability) VALUES (${o}, ${f.tenantA}, 'Opp2 [FICTIF]', ${f.entityA}, 'EUR', 35)`);
    const [r] = await A(f.users.adminA, (tx) => tx`SELECT probability FROM opportunities WHERE id = ${o}`);
    expect(r!.probability).toBe(35);
  });
});

describe("TVA récupérable", () => {
  it("seule une facture fournisseur validée avec TVA est suivie", async () => {
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO vat_recoveries (tenant_id, invoice_id) VALUES (${f.tenantA}, ${cliInv})`)).rejects.toThrow(/TVA récupérable : facture/);
  });

  it("déclarée exige une période ; récupérée exige une date postérieure à la facture", async () => {
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO vat_recoveries (tenant_id, invoice_id, status) VALUES (${f.tenantA}, ${supInv}, 'declaree')`)).rejects.toThrow();
    await A(f.users.financeA, (tx) => tx`INSERT INTO vat_recoveries (tenant_id, invoice_id, status, declared_period) VALUES (${f.tenantA}, ${supInv}, 'declaree', '2026-07')`);
    await expect(A(f.users.financeA, (tx) => tx`UPDATE vat_recoveries SET status = 'recuperee', recovered_on = '2026-06-01' WHERE invoice_id = ${supInv}`)).rejects.toThrow(/antérieure/);
    await A(f.users.financeA, (tx) => tx`UPDATE vat_recoveries SET status = 'recuperee', recovered_on = '2026-08-20' WHERE invoice_id = ${supInv}`);
    const [v] = await A(f.users.financeA, (tx) => tx`SELECT status, declared_period, recovered_on::text AS recovered_on FROM vat_recoveries WHERE invoice_id = ${supInv}`);
    expect(v).toEqual({ status: "recuperee", declared_period: "2026-07", recovered_on: "2026-08-20" });
  });

  it("invisible pour le technicien et pour un autre espace ; non modifiable hors finance", async () => {
    const tech = await A(f.users.techA, (tx) => tx`SELECT count(*)::int AS n FROM vat_recoveries`);
    expect(tech[0]!.n).toBe(0);
    const other = await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT count(*)::int AS n FROM vat_recoveries`);
    expect(other[0]!.n).toBe(0);
    const res = await A(f.users.techA, (tx) => tx`UPDATE vat_recoveries SET notes = 'x' WHERE invoice_id = ${supInv}`);
    expect(res.count).toBe(0);
  });

  it("notes de frais : approuvée avec TVA suivie, soumise refusée ; une seule pièce par suivi ; vue vat_items sous RLS", async () => {
    const sub = randomUUID(), ok = randomUUID();
    await A(f.users.financeA, async (tx) => {
      await tx`INSERT INTO expenses (id, tenant_id, project_id, spent_on, category, label, currency, amount_ttc, tax_amount)
        VALUES (${sub}, ${f.tenantA}, ${project}, '2026-06-10', 'hebergement', 'Hôtel [FICTIF]', 'EUR', 120, 20),
               (${ok}, ${f.tenantA}, ${project}, '2026-06-12', 'repas', 'Repas [FICTIF]', 'EUR', 60, 10)`;
      await tx`UPDATE expenses SET status = 'approuvee' WHERE id = ${ok}`;
    });
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO vat_recoveries (tenant_id, expense_id) VALUES (${f.tenantA}, ${sub})`)).rejects.toThrow(/TVA récupérable : note/);
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO vat_recoveries (tenant_id, invoice_id, expense_id) VALUES (${f.tenantA}, ${supInv}, ${ok})`)).rejects.toThrow();
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO vat_recoveries (tenant_id, expense_id, status, recovered_on) VALUES (${f.tenantA}, ${ok}, 'recuperee', '2026-06-01')`)).rejects.toThrow(/antérieure/);
    await A(f.users.financeA, (tx) => tx`INSERT INTO vat_recoveries (tenant_id, expense_id, status, declared_period) VALUES (${f.tenantA}, ${ok}, 'declaree', '2026-07')`);
    const items = await A(f.users.financeA, (tx) => tx`SELECT source, id, status FROM vat_items WHERE project_id = ${project} ORDER BY source`);
    expect(items.map((x) => [x.source, x.status])).toEqual([["facture", "recuperee"], ["note", "declaree"]]);
    expect(items.some((x) => x.id === sub)).toBe(false);
    const tech = await A(f.users.techA, (tx) => tx`SELECT count(*)::int AS n FROM vat_items WHERE project_id = ${project}`);
    expect(tech[0]!.n).toBe(0);
    const other = await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT count(*)::int AS n FROM vat_items`);
    expect(other[0]!.n).toBe(0);
  });
});
