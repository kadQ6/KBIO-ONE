import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let cdp: string, p1: string, p2: string, org: string, person: string, ext: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  p1 = randomUUID(); p2 = randomUUID(); org = randomUUID(); person = randomUUID(); ext = randomUUID();
  await asSystem(async (tx) => {
    const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`cdp-hr-${randomUUID()}@exemple.test`}, 'CDP RH') RETURNING id`;
    cdp = String(u!.id);
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${cdp}, 'chef_projet')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, manager_id) VALUES
      (${p1}, ${f.tenantA}, ${"H1-" + randomUUID().slice(0, 6).toUpperCase()}, 'Projet RH 1 [FICTIF]', ${f.entityA}, 'maintenance', 'EUR', ${cdp}),
      (${p2}, ${f.tenantA}, ${"H2-" + randomUUID().slice(0, 6).toUpperCase()}, 'Projet RH 2 [FICTIF]', ${f.entityA}, 'maintenance', 'DJF', null)`;
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${org}, ${f.tenantA}, 'Partenaire RH [FICTIF]', ${["partenaire"]})`;
    await tx`INSERT INTO fx_rates (tenant_id, base_currency, quote_currency, rate, rate_date, source) VALUES (${f.tenantA}, 'EUR', 'DJF', 195, '2026-01-01', 'test')`;
  });
});

describe("RH projets", () => {
  it("fiches : employeur entité XOR organisation ; gestion admin/direction/finance ; lecture chef de projet, pas technicien", async () => {
    await A(f.users.financeA, (tx) => tx`INSERT INTO hr_people (id, tenant_id, full_name, employer_entity_id, start_on, end_on)
      VALUES (${person}, ${f.tenantA}, 'Charles [FICTIF]', ${f.entityA}, '2026-01-15', '2027-06-30')`);
    await A(f.users.adminA, (tx) => tx`INSERT INTO hr_people (id, tenant_id, full_name, employer_org_id, contract_type, count_in_finance)
      VALUES (${ext}, ${f.tenantA}, 'Nathan [FICTIF]', ${org}, 'sous_traitance', false)`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO hr_people (tenant_id, full_name, employer_entity_id, employer_org_id) VALUES (${f.tenantA}, 'x', ${f.entityA}, ${org})`))
      .rejects.toThrow(/hr_people_employer/);
    await expect(A(cdp, (tx) => tx`INSERT INTO hr_people (tenant_id, full_name, employer_entity_id) VALUES (${f.tenantA}, 'x', ${f.entityA})`)).rejects.toThrow(/row-level security/);
    expect((await A(cdp, (tx) => tx`SELECT id FROM hr_people WHERE id = ${person}`)).length).toBe(1);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM hr_people`)).length).toBe(0);
    expect((await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM hr_people`)).length).toBe(0);
  });

  it("coûts individuels : admin/direction/finance uniquement", async () => {
    await A(f.users.financeA, (tx) => tx`INSERT INTO hr_cost_rates (tenant_id, person_id, effective_from, currency, gross_salary, employer_charges)
      VALUES (${f.tenantA}, ${person}, '2026-01-01', 'EUR', 3000, 1000)`);
    await A(f.users.adminA, (tx) => tx`INSERT INTO hr_cost_rates (tenant_id, person_id, effective_from, currency, gross_salary) VALUES (${f.tenantA}, ${ext}, '2026-01-01', 'EUR', 6000)`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO hr_cost_rates (tenant_id, person_id, effective_from, currency) VALUES (${f.tenantA}, ${person}, '2026-02-15', 'EUR')`)).rejects.toThrow(/check/);
    expect((await A(cdp, (tx) => tx`SELECT id FROM hr_cost_rates`)).length).toBe(0);
    await expect(A(cdp, (tx) => tx`INSERT INTO hr_cost_rates (tenant_id, person_id, effective_from, currency) VALUES (${f.tenantA}, ${person}, '2026-03-01', 'EUR')`)).rejects.toThrow(/row-level security/);
  });

  it("affectations : chef de projet sur ses projets ; total ≤ 100 % tous projets ; période d'emploi", async () => {
    await A(cdp, (tx) => tx`INSERT INTO hr_allocations (tenant_id, person_id, project_id, month, percent) VALUES (${f.tenantA}, ${person}, ${p1}, '2026-10-01', 50)`);
    await expect(A(cdp, (tx) => tx`INSERT INTO hr_allocations (tenant_id, person_id, project_id, month, percent) VALUES (${f.tenantA}, ${person}, ${p2}, '2026-10-01', 10)`))
      .rejects.toThrow(/row-level security/);
    await A(f.users.financeA, (tx) => tx`INSERT INTO hr_allocations (tenant_id, person_id, project_id, month, percent) VALUES (${f.tenantA}, ${person}, ${p2}, '2026-10-01', 50)`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO hr_allocations (tenant_id, person_id, project_id, month, percent) VALUES (${f.tenantA}, ${person}, ${p2}, '2026-11-01', 60),
      (${f.tenantA}, ${person}, ${p1}, '2026-11-01', 50)`)).rejects.toThrow(/supérieure à 100/);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO hr_allocations (tenant_id, person_id, project_id, month, percent) VALUES (${f.tenantA}, ${person}, ${p1}, '2025-12-01', 10)`))
      .rejects.toThrow(/période d'emploi/);
    // Le chef de projet ne voit que les affectations de ses projets
    expect((await A(cdp, (tx) => tx`SELECT project_id FROM hr_allocations WHERE person_id = ${person}`)).map((r) => r.project_id)).toEqual([p1]);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM hr_allocations`)).length).toBe(0);
    await A(f.users.adminA, (tx) => tx`INSERT INTO hr_allocations (tenant_id, person_id, project_id, month, percent) VALUES (${f.tenantA}, ${ext}, ${p1}, '2026-10-01', 100)`);
  });

  it("coût agrégé par projet : chef de projet → charge en mois-ETP sans montant (salaire non déductible) ; finance → montants ; technicien et autre tenant : rien", async () => {
    const rows = await A(cdp, (tx) => tx`SELECT project_id, to_char(month, 'YYYY-MM') AS m, currency, counted, amount::text AS amount, unpriced, fte::text AS fte
      FROM app.project_hr_costs(${[p1, p2]}::uuid[]) ORDER BY counted DESC`);
    // p2 hors périmètre du chef de projet ; Charles 50 % (compté), Nathan 100 % (hors finance) : aucun montant ni devise
    expect(rows).toEqual([
      { project_id: p1, m: "2026-10", currency: null, counted: true, amount: "0.00", unpriced: 0, fte: "0.50" },
      { project_id: p1, m: "2026-10", currency: null, counted: false, amount: "0.00", unpriced: 0, fte: "1.00" },
    ]);
    const adm = await A(f.users.adminA, (tx) => tx`SELECT currency, counted, amount::text AS amount, fte::text AS fte
      FROM app.project_hr_costs(${[p1]}::uuid[]) ORDER BY counted DESC`);
    expect(adm).toEqual([{ currency: "EUR", counted: true, amount: "2000.00", fte: "0.50" }, { currency: "EUR", counted: false, amount: "6000.00", fte: "1.00" }]);
    const fin = await A(f.users.financeA, (tx) => tx`SELECT amount::text AS a FROM app.project_hr_costs(${[p2]}::uuid[])`);
    expect(fin.map((r) => r.a)).toEqual(["2000.00"]);
    expect((await A(f.users.techA, (tx) => tx`SELECT * FROM app.project_hr_costs(${[p1]}::uuid[])`)).length).toBe(0);
    expect((await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT * FROM app.project_hr_costs(${[p1]}::uuid[])`)).length).toBe(0);
  });

  it("relevé bancaire importé : lisible par finance, pas par un chef de projet (salaires)", async () => {
    const id = randomUUID(), hash = randomUUID().replace(/-/g, "").padEnd(64, "0");
    await A(f.users.financeA, (tx) => tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
      VALUES (${id}, ${f.tenantA}, 'releve [FICTIF].csv', 'text/csv', 10, ${hash}, ${`${f.tenantA}/${hash}`}, 'releve_bancaire')`);
    expect((await A(f.users.adminA, (tx) => tx`SELECT id FROM documents WHERE id = ${id}`)).length).toBe(1);
    expect((await A(cdp, (tx) => tx`SELECT id FROM documents WHERE id = ${id}`)).length).toBe(0);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM documents WHERE id = ${id}`)).length).toBe(0);
  });

  it("notes de frais rattachées à la personne", async () => {
    await A(f.users.financeA, (tx) => tx`INSERT INTO expenses (tenant_id, project_id, person_id, spent_on, category, label, currency, amount_ttc)
      VALUES (${f.tenantA}, ${p1}, ${person}, '2026-10-12', 'transport', 'Taxi [FICTIF]', 'EUR', 40)`);
    const [e] = await asSystem((tx) => tx`SELECT person_id FROM expenses WHERE project_id = ${p1}`);
    expect(e!.person_id).toBe(person);
  });

  it("équipes : compétences ; missions sans chevauchement (annulées ignorées) ; chef de projet sur ses projets ; indisponibilités RH", async () => {
    await A(f.users.adminA, (tx) => tx`UPDATE hr_people SET skills = ${["Imagerie", "Oxygène"]} WHERE id = ${person}`);
    expect((await A(cdp, (tx) => tx`SELECT id FROM hr_people WHERE 'Oxygène' = ANY(skills)`)).map((r) => r.id)).toEqual([person]);
    const ins = (u: string, project: string | null, s: string, e: string, status = "prevue") => A(u, (tx) => tx`INSERT INTO hr_missions (tenant_id, person_id, project_id, purpose, destination, start_on, end_on, status)
      VALUES (${f.tenantA}, ${person}, ${project}, 'Installation [FICTIF]', 'Djibouti', ${s}, ${e}, ${status})`);
    await ins(cdp, p1, "2026-11-02", "2026-11-10");
    await expect(ins(f.users.adminA, p2, "2026-11-09", "2026-11-12")).rejects.toThrow(/chevauchement/);
    await ins(f.users.adminA, p2, "2026-11-09", "2026-11-12", "annulee");
    await expect(ins(cdp, p2, "2026-12-01", "2026-12-03")).rejects.toThrow(/row-level security/);
    await expect(ins(cdp, null, "2026-12-01", "2026-12-03")).rejects.toThrow(/row-level security/);
    expect((await A(cdp, (tx) => tx`SELECT id FROM hr_missions WHERE person_id = ${person}`)).length).toBe(2);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM hr_missions`)).length).toBe(0);
    await A(f.users.financeA, (tx) => tx`INSERT INTO hr_absences (tenant_id, person_id, kind, start_on, end_on) VALUES (${f.tenantA}, ${person}, 'conges', '2026-12-20', '2026-12-31')`);
    await expect(A(cdp, (tx) => tx`INSERT INTO hr_absences (tenant_id, person_id, kind, start_on, end_on) VALUES (${f.tenantA}, ${person}, 'conges', '2027-01-02', '2027-01-03')`))
      .rejects.toThrow(/row-level security/);
    expect((await A(cdp, (tx) => tx`SELECT kind FROM hr_absences WHERE person_id = ${person}`)).map((r) => r.kind)).toEqual(["conges"]);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM hr_absences`)).length).toBe(0);
  });
});
