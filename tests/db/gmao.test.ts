import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let p1: string, p2: string, eq: string, other: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  p1 = randomUUID(); p2 = randomUUID(); eq = randomUUID(); other = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency) VALUES
      (${p1}, ${f.tenantA}, ${"G1-" + randomUUID().slice(0, 6).toUpperCase()}, 'Base 1', ${f.entityA}, 'maintenance', 'EUR'),
      (${p2}, ${f.tenantA}, ${"G2-" + randomUUID().slice(0, 6).toUpperCase()}, 'Base 2', ${f.entityA}, 'maintenance', 'EUR')`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${f.tenantA}, ${p1}, ${f.users.techA}, 'membre')`;
  });
  await A(f.users.adminA, async (tx) => {
    await tx`INSERT INTO equipment (id, tenant_id, designation, project_id) VALUES (${eq}, ${f.tenantA}, 'Moniteur [FICTIF]', ${p1}), (${other}, ${f.tenantA}, 'Pousse-seringue [FICTIF]', ${p2})`;
  });
});

describe("GMAO par projet", () => {
  it("équipement visible dans le périmètre de sa base seulement (technicien membre de la base 1)", async () => {
    const rows = await A(f.users.techA, (tx) => tx`SELECT id FROM equipment WHERE id IN (${eq}, ${other})`);
    expect(rows.map((r) => r.id)).toEqual([eq]);
    expect((await A(f.users.techA, (tx) => tx`UPDATE equipment SET notes = 'x' WHERE id = ${other}`)).count).toBe(0);
  });

  it("demande → OT → en cours → résolue → clôturée : code, horodatages, état de l'équipement ; transitions contrôlées", async () => {
    const w = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO work_orders (id, tenant_id, project_id, equipment_id, title, priority, equipment_down, reported_at)
      VALUES (${w}, ${f.tenantA}, ${p1}, ${eq}, 'Écran noir', 'urgente', true, now() - interval '3 hours')`);
    const st = async () => (await asSystem((tx) => tx`SELECT status FROM equipment WHERE id = ${eq}`))[0]!.status;
    expect(await st()).toBe("en_panne");
    const [c] = await asSystem((tx) => tx`SELECT code FROM work_orders WHERE id = ${w}`);
    expect(c!.code).toMatch(/^DI-\d{4}-\d{5}$/);
    await expect(A(f.users.techA, (tx) => tx`UPDATE work_orders SET status = 'cloture' WHERE id = ${w}`)).rejects.toThrow(/Transition non autorisée/);
    await A(f.users.techA, (tx) => tx`UPDATE work_orders SET status = 'planifie' WHERE id = ${w}`);
    await A(f.users.techA, (tx) => tx`UPDATE work_orders SET status = 'en_cours' WHERE id = ${w}`);
    await expect(A(f.users.techA, (tx) => tx`UPDATE work_orders SET status = 'resolu' WHERE id = ${w}`)).rejects.toThrow(/resolution|check/i);
    await A(f.users.techA, (tx) => tx`UPDATE work_orders SET status = 'resolu', resolution = 'Carte remplacée' WHERE id = ${w}`);
    expect(await st()).toBe("en_service");
    await A(f.users.techA, (tx) => tx`UPDATE work_orders SET status = 'cloture' WHERE id = ${w}`);
    const [r] = await asSystem((tx) => tx`SELECT acknowledged_at IS NOT NULL AS ack, started_at IS NOT NULL AS st, resolved_at IS NOT NULL AS res, closed_at IS NOT NULL AS cl FROM work_orders WHERE id = ${w}`);
    expect(r).toEqual({ ack: true, st: true, res: true, cl: true });
    await expect(A(f.users.techA, (tx) => tx`UPDATE work_orders SET title = 'x' WHERE id = ${w}`)).rejects.toThrow(/close/);
  });

  it("équipement d'une autre base refusé (demande, intervention) ; transfert tracé, refusé si demande ouverte", async () => {
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO work_orders (tenant_id, project_id, equipment_id, title) VALUES (${f.tenantA}, ${p1}, ${other}, 'x')`)).rejects.toThrow(/base GMAO/);
    const itv = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on) VALUES (${itv}, ${f.tenantA}, ${p1}, ${["corrective"]}, 'x', current_date)`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id) VALUES (${f.tenantA}, ${itv}, ${other})`)).rejects.toThrow(/autre base/);
    // Sans base : rattaché à la base de l'intervention
    const loose = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO equipment (id, tenant_id, designation) VALUES (${loose}, ${f.tenantA}, 'Sans base [FICTIF]')`);
    await A(f.users.adminA, (tx) => tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id) VALUES (${f.tenantA}, ${itv}, ${loose})`);
    expect((await asSystem((tx) => tx`SELECT project_id FROM equipment WHERE id = ${loose}`))[0]!.project_id).toBe(p1);

    const open = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO work_orders (id, tenant_id, project_id, equipment_id, title) VALUES (${open}, ${f.tenantA}, ${p2}, ${other}, 'Bruit')`);
    await expect(A(f.users.adminA, (tx) => tx`UPDATE equipment SET project_id = ${p1} WHERE id = ${other}`)).rejects.toThrow(/Transfert impossible/);
    await A(f.users.adminA, (tx) => tx`UPDATE work_orders SET status = 'rejete', reject_reason = 'Doublon' WHERE id = ${open}`);
    await A(f.users.adminA, (tx) => tx`UPDATE equipment SET project_id = ${p1} WHERE id = ${other}`);
    const tr = await asSystem((tx) => tx`SELECT from_project_id, to_project_id, transferred_by FROM equipment_transfers WHERE equipment_id = ${other}`);
    expect(tr).toEqual([{ from_project_id: p2, to_project_id: p1, transferred_by: f.users.adminA }]);
  });

  it("budget et paramètres : gestion réservée (technicien refusé) ; coûts saisis par les membres ; poste unique par année", async () => {
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO gmao_budget_lines (tenant_id, project_id, year, category, amount) VALUES (${f.tenantA}, ${p1}, 2027, 'pieces', 1000)`)).rejects.toThrow(/row-level security/);
    await A(f.users.adminA, async (tx) => {
      await tx`INSERT INTO gmao_budget_lines (tenant_id, project_id, year, category, amount) VALUES (${f.tenantA}, ${p1}, 2027, 'pieces', 1000)`;
      await tx`INSERT INTO gmao_settings (tenant_id, project_id, hourly_rate) VALUES (${f.tenantA}, ${p1}, 45)`;
    });
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO gmao_budget_lines (tenant_id, project_id, year, category, amount) VALUES (${f.tenantA}, ${p1}, 2027, 'pieces', 5)`)).rejects.toThrow(/duplicate|unique/i);
    await A(f.users.techA, (tx) => tx`INSERT INTO maintenance_costs (tenant_id, project_id, incurred_on, category, label, amount) VALUES (${f.tenantA}, ${p1}, '2027-03-01', 'pieces', 'Carte mère', 320)`);
    expect((await A(f.users.techA, (tx) => tx`SELECT count(*)::int AS n FROM maintenance_costs WHERE project_id = ${p1}`))[0]!.n).toBe(1);
    expect((await A(f.users.techA, (tx) => tx`SELECT count(*)::int AS n FROM gmao_budget_lines WHERE project_id = ${p2}`))[0]!.n).toBe(0);
  });

  it("isolation entre espaces", async () => {
    expect((await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT count(*)::int AS n FROM work_orders`))[0]!.n).toBe(0);
    expect((await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT count(*)::int AS n FROM equipment WHERE id = ${eq}`))[0]!.n).toBe(0);
  });
});
