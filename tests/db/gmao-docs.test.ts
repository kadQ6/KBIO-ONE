import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });
beforeAll(async () => { f = await createFixture(); });

describe("GMAO — documentation technique par modèle", () => {
  it("clé fabricant|modèle normalisée ; document lisible par le technicien via le modèle ; hors périmètre biomédical : invisible", async () => {
    const doc = randomUUID(), sha = randomUUID().replace(/-/g, "").padEnd(64, "0");
    await A(f.users.techA, async (tx) => {
      await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
        VALUES (${doc}, ${f.tenantA}, 'manuel.pdf', 'application/pdf', 10, ${sha}, ${"k/" + sha}, 'documentation_technique')`;
      await tx`INSERT INTO model_documents (tenant_id, manufacturer, model, doc_type, title, document_id)
        VALUES (${f.tenantA}, ' Dräger ', 'Savina 300', 'manuel_service', 'Manuel de service [FICTIF]', ${doc})`;
    });
    const [m] = await A(f.users.techA, (tx) => tx`SELECT model_key = app.model_key('DRAGER', 'savina 300') AS same FROM model_documents WHERE document_id = ${doc}`);
    expect(m!.same).toBe(true);
    // Même fichier, même modèle : refusé (doublon)
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO model_documents (tenant_id, manufacturer, model, doc_type, title, document_id)
      VALUES (${f.tenantA}, 'drager', 'SAVINA 300', 'autre', 'x', ${doc})`)).rejects.toThrow(/duplicate|unique/);
    expect(await A(f.users.financeA, (tx) => tx`SELECT id FROM model_documents WHERE document_id = ${doc}`)).toHaveLength(0);
    expect(await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM model_documents WHERE document_id = ${doc}`)).toHaveLength(0);
    // Valeur d'acquisition : négative refusée
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO equipment (tenant_id, designation, acquisition_value) VALUES (${f.tenantA}, 'x', -1)`)).rejects.toThrow(/check/);
  });
});
