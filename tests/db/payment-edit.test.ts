import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { asSystem, asUser, createFixture, sql } from "./helpers";

afterAll(async () => { await sql.end(); });

describe("correction et suppression des paiements", () => {
  it("date et montant corrigeables ; garde-fous : affecté, rapproché, mois clôturé, rôle ; suppression avec ses affectations", async () => {
    const f = await createFixture();
    const A = <T,>(fn: Parameters<typeof asUser<T>>[2]) => asUser(f.users.financeA, f.tenantA, fn);
    const project = randomUUID(), client = randomUUID(), other = randomUUID(), inv = randomUUID(), pay = randomUUID(), acc = randomUUID(), bt = randomUUID();
    await asSystem(async (tx) => {
      await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${client}, ${f.tenantA}, 'Client', '{client}'), (${other}, ${f.tenantA}, 'Autre', '{client}')`;
      await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency) VALUES (${project}, ${f.tenantA}, 'KFR-2026-901', 'P', ${f.entityA}, 'vente', 'EUR')`;
      await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht, status)
               VALUES (${inv}, ${f.tenantA}, ${project}, 'client', ${client}, 'F-1', '2026-10-01', 'EUR', 100000, 'validee')`;
      await tx`INSERT INTO bank_accounts (id, tenant_id, legal_entity_id, name, currency, opening_date) VALUES (${acc}, ${f.tenantA}, ${f.entityA}, 'Banque', 'EUR', '2026-01-01')`;
    });
    await A(async (tx) => {
      await tx`INSERT INTO payments (id, tenant_id, legal_entity_id, direction, org_id, paid_on, currency, amount)
               VALUES (${pay}, ${f.tenantA}, ${f.entityA}, 'encaissement', ${client}, '2026-10-17', 'EUR', 39711.22)`;
      await tx`INSERT INTO payment_allocations (tenant_id, payment_id, invoice_id, amount) VALUES (${f.tenantA}, ${pay}, ${inv}, 39711.22)`;
    });
    // Correction de la date (avance) et de la référence
    await A((tx) => tx`UPDATE payments SET paid_on = '2026-10-20', reference = 'VIR-123' WHERE id = ${pay}`);
    expect((await A((tx) => tx`SELECT paid_on::text AS d FROM payments WHERE id = ${pay}`))[0]!.d).toBe("2026-10-20");
    // Montant sous le total affecté, ou changement de tiers : refusés
    await expect(A((tx) => tx`UPDATE payments SET amount = 100 WHERE id = ${pay}`)).rejects.toThrow(/déjà affecté/);
    await expect(A((tx) => tx`UPDATE payments SET org_id = ${other} WHERE id = ${pay}`)).rejects.toThrow(/non modifiables/);
    await A((tx) => tx`UPDATE payments SET amount = 40000 WHERE id = ${pay}`);
    // Technicien : aucune modification (RLS)
    expect((await asUser(f.users.techA, f.tenantA, (tx) => tx`UPDATE payments SET paid_on = '2026-10-21' WHERE id = ${pay}`)).count).toBe(0);
    // Rapproché : figé tant que le rapprochement n'est pas annulé
    await A(async (tx) => {
      await tx`INSERT INTO bank_transactions (id, tenant_id, bank_account_id, booked_on, amount, label, dedupe_key) VALUES (${bt}, ${f.tenantA}, ${acc}, '2026-10-20', 40000, 'VIR', ${randomUUID()})`;
      await tx`UPDATE bank_transactions SET payment_id = ${pay} WHERE id = ${bt}`;
    });
    await expect(A((tx) => tx`UPDATE payments SET paid_on = '2026-10-22' WHERE id = ${pay}`)).rejects.toThrow(/rapprochement/);
    await expect(A((tx) => tx`DELETE FROM payments WHERE id = ${pay}`)).rejects.toThrow(/rapprochement/);
    await A((tx) => tx`UPDATE payments SET notes = 'ok' WHERE id = ${pay}`); // champs sans incidence bancaire : modifiables
    await A((tx) => tx`UPDATE bank_transactions SET payment_id = NULL WHERE id = ${bt}`);
    // Mois clôturé : bloqué
    await A((tx) => tx`INSERT INTO period_closures (tenant_id, legal_entity_id, month) VALUES (${f.tenantA}, ${f.entityA}, '2026-10-01')`);
    await expect(A((tx) => tx`DELETE FROM payments WHERE id = ${pay}`)).rejects.toThrow(/clôturée/);
    await asSystem((tx) => tx`DELETE FROM period_closures WHERE tenant_id = ${f.tenantA}`);
    // Suppression : affectations supprimées, facture de nouveau due
    expect((await A((tx) => tx`DELETE FROM payments WHERE id = ${pay}`)).count).toBe(1);
    const [n] = await asSystem((tx) => tx`SELECT count(*)::int AS n FROM payment_allocations WHERE invoice_id = ${inv}`);
    expect(n!.n).toBe(0);
  });
});
