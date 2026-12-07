import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let project: string, project2: string, client: string, ecode: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

const draft = (p: string, opts: { number?: string | null; date?: string; kind?: "facture" | "avoir"; credited?: string } = {}) => A(f.users.financeA, async (tx) => {
  const id = randomUUID();
  await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, kind, credited_invoice_id, org_id, number, issue_date, currency, amount_ht)
    VALUES (${id}, ${f.tenantA}, ${p}, 'client', ${opts.kind ?? "facture"}, ${opts.credited ?? null}, ${client}, ${opts.number ?? null}, ${opts.date ?? "2031-03-10"}, 'EUR', 100)`;
  return id;
});
const validate = (id: string) => A(f.users.financeA, (tx) => tx`UPDATE invoices SET status = 'validee' WHERE id = ${id}`);
const row = async (id: string) => (await asSystem((tx) => tx`SELECT number, draft_number, legal_seq FROM invoices WHERE id = ${id}`))[0]!;

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); project2 = randomUUID(); client = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${client}, ${f.tenantA}, 'Client [FICTIF]', '{client}')`;
    for (const [id, ent] of [[project, f.entityA], [project2, f.entityA2]] as const)
      await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
        VALUES (${id}, ${f.tenantA}, ${"NUM-" + randomUUID().slice(0, 6)}, 'Numérotation [FICTIF]', ${ent}, 'vente', 'EUR')`;
    ecode = String((await tx`SELECT code FROM legal_entities WHERE id = ${f.entityA}`)[0]!.code);
  });
});

describe("numérotation légale des factures clients", () => {
  it("brouillon : numéro provisoire ; validation : série continue FA-<entité>-<année>, référence saisie conservée", async () => {
    const a = await draft(project);
    expect((await row(a)).number).toMatch(/^PROV-[0-9A-F]{8}$/);
    const b = await draft(project, { number: "MA-REF-1" });
    await validate(b); await validate(a);
    expect(await row(b)).toEqual({ number: `FA-${ecode}-2031-00001`, draft_number: "MA-REF-1", legal_seq: 1 });
    expect(await row(a)).toEqual({ number: `FA-${ecode}-2031-00002`, draft_number: null, legal_seq: 2 });
    // numéro légal figé : ni modification ni suppression
    await expect(A(f.users.financeA, (tx) => tx`UPDATE invoices SET number = 'X' WHERE id = ${a}`)).rejects.toThrow(/immuable/);
    await expect(A(f.users.financeA, (tx) => tx`DELETE FROM invoices WHERE id = ${a}`)).rejects.toThrow(/suppression impossible/);
  });

  it("brouillon supprimé ou validation échouée : aucun numéro consommé (pas de trou) ; séries distinctes par année, entité et avoir", async () => {
    const del = await draft(project);
    await A(f.users.financeA, (tx) => tx`DELETE FROM invoices WHERE id = ${del}`);
    // échec dans la même transaction : le compteur revient en arrière
    const fail = await draft(project);
    await expect(A(f.users.financeA, async (tx) => { await tx`UPDATE invoices SET status = 'validee' WHERE id = ${fail}`; throw new Error("annulé"); })).rejects.toThrow("annulé");
    await validate(fail);
    expect((await row(fail)).number).toBe(`FA-${ecode}-2031-00003`);
    const next = await draft(project, { date: "2032-01-05" }); await validate(next);
    expect((await row(next)).number).toBe(`FA-${ecode}-2032-00001`);
    const other = await draft(project2); await validate(other);
    expect((await row(other)).legal_seq).toBe(1);
    const av = await draft(project, { kind: "avoir", credited: fail }); await validate(av);
    expect((await row(av)).number).toBe(`AV-${ecode}-2031-00001`);
  });

  it("numéro légal déjà porté (référence saisie au même format) : jamais réattribué", async () => {
    const typed = await draft(project, { number: `FA-${ecode}-2034-00001`, date: "2034-01-10" });
    const a = await draft(project, { date: "2034-01-11" }); await validate(a);
    expect((await row(a)).number).toBe(`FA-${ecode}-2034-00002`);
    await validate(typed);
    expect(await row(typed)).toEqual({ number: `FA-${ecode}-2034-00003`, draft_number: `FA-${ecode}-2034-00001`, legal_seq: 3 });
  });

  it("validations concurrentes : numéros distincts et consécutifs", async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => draft(project, { date: "2033-02-01" })));
    await Promise.all(ids.map(validate));
    const seqs = (await Promise.all(ids.map(row))).map((r) => r.legal_seq).sort((x, y) => Number(x) - Number(y));
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("facture fournisseur : numéro du fournisseur obligatoire et conservé ; compteurs lisibles par la finance, pas par le technicien", async () => {
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht)
      VALUES (${f.tenantA}, ${project}, 'fournisseur', ${client}, '  ', '2031-03-10', 'EUR', 10)`)).rejects.toThrow(/fournisseur obligatoire/);
    const id = randomUUID();
    await A(f.users.financeA, (tx) => tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, number, issue_date, currency, amount_ht)
      VALUES (${id}, ${f.tenantA}, ${project}, 'fournisseur', ${client}, 'F-SUP-77', '2031-03-10', 'EUR', 10)`);
    await validate(id);
    expect(await row(id)).toEqual({ number: "F-SUP-77", draft_number: null, legal_seq: null });
    expect((await A(f.users.financeA, (tx) => tx`SELECT * FROM invoice_sequences`)).length).toBeGreaterThan(0);
    expect((await A(f.users.techA, (tx) => tx`SELECT * FROM invoice_sequences`)).length).toBe(0);
    await expect(A(f.users.financeA, (tx) => tx`UPDATE invoice_sequences SET last_no = 1`)).rejects.toThrow(/permission denied/);
  });
});
