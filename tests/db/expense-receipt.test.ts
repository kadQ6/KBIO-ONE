import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

/** Justificatif de note de frais (migration 0035) : lisible par qui voit la note, et seulement tant qu'il y est rattaché. */
let f: Fixture;
let project: string, expense: string, doc: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
const seeDoc = (u: string, tenant?: string) => asUser(u, tenant ?? f.tenantA, (tx) => tx`SELECT id FROM documents WHERE id = ${doc}`).then((r) => r.length);
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); expense = randomUUID(); doc = randomUUID();
  const hash = randomUUID().replace(/-/g, "").padEnd(64, "0");
  await asSystem(async (tx) => {
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${project}, ${f.tenantA}, ${"NF-" + randomUUID().slice(0, 6).toUpperCase()}, 'Projet frais [FICTIF]', ${f.entityA}, 'maintenance', 'EUR')`;
    // Document sans auteur : seule la règle « rattaché à une note visible » peut l'ouvrir à la finance
    await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
      VALUES (${doc}, ${f.tenantA}, 'ticket [FICTIF].pdf', 'application/pdf', 10, ${hash}, ${`${f.tenantA}/${hash}`}, 'justificatif_frais')`;
  });
});

describe("justificatif de note de frais", () => {
  it("non rattaché : invisible pour la finance (hors lecture Business)", async () => {
    expect(await seeDoc(f.users.financeA)).toBe(0);
  });

  it("rattaché : lisible par la finance qui voit la note ; ni technicien ni autre espace", async () => {
    await A(f.users.financeA, (tx) => tx`INSERT INTO expenses (id, tenant_id, project_id, spent_on, category, label, currency, amount_ttc, document_id)
      VALUES (${expense}, ${f.tenantA}, ${project}, '2026-12-01', 'repas', 'Repas [FICTIF]', 'EUR', 25, ${doc})`);
    expect(await seeDoc(f.users.financeA)).toBe(1);
    expect(await seeDoc(f.users.techA)).toBe(0);
    expect(await seeDoc(f.users.adminB, f.tenantB)).toBe(0);
  });

  it("détaché : de nouveau invisible pour la finance", async () => {
    await A(f.users.financeA, (tx) => tx`UPDATE expenses SET document_id = NULL WHERE id = ${expense}`);
    expect(await seeDoc(f.users.financeA)).toBe(0);
  });
});
