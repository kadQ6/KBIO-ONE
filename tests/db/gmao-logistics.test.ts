import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let p1: string, p2: string, part: string, eq: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });
const level = async (store: string | null) => Number((await asSystem((tx) => tx`SELECT coalesce(sum(quantity), 0)::float AS l FROM stock_movements
  WHERE part_id = ${part} AND project_id IS NOT DISTINCT FROM ${store}::uuid`))[0]!.l);

beforeAll(async () => {
  f = await createFixture();
  p1 = randomUUID(); p2 = randomUUID(); part = randomUUID(); eq = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency) VALUES
      (${p1}, ${f.tenantA}, ${"L1-" + randomUUID().slice(0, 6).toUpperCase()}, 'Base L1', ${f.entityA}, 'maintenance', 'EUR'),
      (${p2}, ${f.tenantA}, ${"L2-" + randomUUID().slice(0, 6).toUpperCase()}, 'Base L2', ${f.entityA}, 'maintenance', 'EUR')`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${f.tenantA}, ${p1}, ${f.users.techA}, 'membre')`;
  });
  await A(f.users.adminA, async (tx) => {
    await tx`INSERT INTO parts (id, tenant_id, reference, designation) VALUES (${part}, ${f.tenantA}, ${"P-" + randomUUID().slice(0, 8)}, 'Batterie [FICTIF]')`;
    await tx`INSERT INTO equipment (id, tenant_id, designation, project_id) VALUES (${eq}, ${f.tenantA}, 'Défibrillateur [FICTIF]', ${p1})`;
  });
});

describe("GMAO — logistique par base", () => {
  it("stock par magasin : central / base, transfert équilibré, consommation d'intervention dans le magasin de sa base, jamais négatif", async () => {
    await A(f.users.adminA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity) VALUES (${f.tenantA}, ${part}, 'entree', 10)`);
    await A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id, unit_cost) VALUES (${f.tenantA}, ${part}, 'entree', 2, ${p1}, 40)`);
    // Coût unitaire réservé aux entrées d'un magasin de base
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, unit_cost) VALUES (${f.tenantA}, ${part}, 'entree', 1, 5)`)).rejects.toThrow(/stock_movements_cost/);
    // Transfert central → base 1 : deux mouvements opposés
    const tr = randomUUID();
    await A(f.users.techA, async (tx) => {
      await tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id, transfer_id) VALUES (${f.tenantA}, ${part}, 'transfert', -4, null, ${tr})`;
      await tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id, transfer_id) VALUES (${f.tenantA}, ${part}, 'transfert', 4, ${p1}, ${tr})`;
    });
    expect([await level(null), await level(p1)]).toEqual([6, 6]);
    // Transfert déséquilibré refusé (contrôle en fin de transaction)
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id, transfer_id) VALUES (${f.tenantA}, ${part}, 'transfert', 3, ${p2}, ${randomUUID()})`)).rejects.toThrow(/incohérent/);
    // Base 2 : non accessible au technicien (membre de la base 1 seulement)
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id) VALUES (${f.tenantA}, ${part}, 'entree', 1, ${p2})`)).rejects.toThrow(/row-level security/);
    // Consommation d'une intervention de la base 1 : magasin de la base 1
    const itv = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on) VALUES (${itv}, ${f.tenantA}, ${p1}, ${["corrective"]}, 'x', current_date)`);
    await A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, intervention_id) VALUES (${f.tenantA}, ${part}, 'sortie', -5, ${itv})`);
    expect([await level(null), await level(p1)]).toEqual([6, 1]);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, intervention_id) VALUES (${f.tenantA}, ${part}, 'sortie', -2, ${itv})`)).rejects.toThrow(/Stock insuffisant/);
  });

  it("accessoires : visibles et modifiables dans le périmètre de l'équipement", async () => {
    const other = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO equipment (id, tenant_id, designation, project_id) VALUES (${other}, ${f.tenantA}, 'Autre base [FICTIF]', ${p2})`);
    await A(f.users.techA, (tx) => tx`INSERT INTO equipment_accessories (tenant_id, equipment_id, designation, quantity) VALUES (${f.tenantA}, ${eq}, 'Palettes adultes [FICTIF]', 2)`);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO equipment_accessories (tenant_id, equipment_id, designation) VALUES (${f.tenantA}, ${other}, 'x')`)).rejects.toThrow(/row-level security/);
    await A(f.users.techA, (tx) => tx`UPDATE equipment_accessories SET status = 'manquant' WHERE equipment_id = ${eq}`);
    const [a] = await asSystem((tx) => tx`SELECT status FROM equipment_accessories WHERE equipment_id = ${eq}`);
    expect(a!.status).toBe("manquant");
  });

  it("atelier : entrée → diagnostic → réparation → sortie ; état de l'équipement ; un seul passage ouvert ; transitions contrôlées", async () => {
    const j = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO workshop_jobs (id, tenant_id, project_id, equipment_id, received_from, condition_in) VALUES (${j}, ${f.tenantA}, ${p1}, ${eq}, 'Urgences [FICTIF]', 'Ne s''allume pas')`);
    const st = async () => (await asSystem((tx) => tx`SELECT status FROM equipment WHERE id = ${eq}`))[0]!.status;
    expect(await st()).toBe("en_maintenance");
    const [c] = await asSystem((tx) => tx`SELECT code FROM workshop_jobs WHERE id = ${j}`);
    expect(c!.code).toMatch(/^AT-\d{4}-\d{5}$/);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO workshop_jobs (tenant_id, project_id, equipment_id) VALUES (${f.tenantA}, ${p1}, ${eq})`)).rejects.toThrow(/workshop_open_equipment_idx|duplicate/);
    await expect(A(f.users.techA, (tx) => tx`UPDATE workshop_jobs SET status = 'en_reparation' WHERE id = ${j}`)).rejects.toThrow(/Transition atelier/);
    await A(f.users.techA, (tx) => tx`UPDATE workshop_jobs SET status = 'diagnostic' WHERE id = ${j}`);
    await expect(A(f.users.techA, (tx) => tx`UPDATE workshop_jobs SET status = 'en_reparation' WHERE id = ${j}`)).rejects.toThrow(/check/);
    await A(f.users.techA, (tx) => tx`UPDATE workshop_jobs SET status = 'en_reparation', diagnosis = 'Batterie HS' WHERE id = ${j}`);
    await expect(A(f.users.techA, (tx) => tx`UPDATE workshop_jobs SET status = 'sorti', outcome = 'repare', released_on = current_date WHERE id = ${j}`)).rejects.toThrow(/Réparation effectuée/);
    await A(f.users.techA, (tx) => tx`UPDATE workshop_jobs SET status = 'sorti', outcome = 'repare', released_on = current_date, repair_done = 'Batterie remplacée' WHERE id = ${j}`);
    expect(await st()).toBe("en_service");
    await expect(A(f.users.techA, (tx) => tx`UPDATE workshop_jobs SET returned_to = 'x' WHERE id = ${j}`)).rejects.toThrow(/clos/);
    // Nouveau passage possible une fois sorti ; équipement d'une autre base refusé
    await A(f.users.techA, (tx) => tx`INSERT INTO workshop_jobs (tenant_id, project_id, equipment_id) VALUES (${f.tenantA}, ${p1}, ${eq})`);
    const other = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO equipment (id, tenant_id, designation, project_id) VALUES (${other}, ${f.tenantA}, 'Autre [FICTIF]', ${p2})`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO workshop_jobs (tenant_id, project_id, equipment_id) VALUES (${f.tenantA}, ${p1}, ${other})`)).rejects.toThrow(/base GMAO/);
  });

  it("réservations : disponible = stock − réservé ; sorties des autres bloquées ; consommation imputée ; libération à la validation", async () => {
    const pr = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO parts (id, tenant_id, reference, designation) VALUES (${pr}, ${f.tenantA}, ${"R-" + randomUUID().slice(0, 8)}, 'Capteur SpO2 [FICTIF]')`);
    await A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id) VALUES (${f.tenantA}, ${pr}, 'entree', 5, ${p1})`);
    const [i1, i2] = [randomUUID(), randomUUID()];
    await A(f.users.adminA, (tx) => tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on) VALUES
      (${i1}, ${f.tenantA}, ${p1}, ${["preventive"]}, 'Préventif', current_date + 7), (${i2}, ${f.tenantA}, ${p1}, ${["corrective"]}, 'Panne', current_date)`);
    const resv = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO part_reservations (id, tenant_id, intervention_id, part_id, quantity) VALUES (${resv}, ${f.tenantA}, ${i1}, ${pr}, 4)`);
    const [r0] = await asSystem((tx) => tx`SELECT project_id, status FROM part_reservations WHERE id = ${resv}`);
    expect([r0!.project_id, r0!.status]).toEqual([p1, "active"]);
    // Disponible = 1 : une autre réservation de 2 est refusée, une sortie d'une autre intervention de 2 aussi
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO part_reservations (tenant_id, intervention_id, part_id, quantity) VALUES (${f.tenantA}, ${i2}, ${pr}, 2)`)).rejects.toThrow(/disponible insuffisant/);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, intervention_id) VALUES (${f.tenantA}, ${pr}, 'sortie', -2, ${i2})`)).rejects.toThrow(/réservé pour une autre/);
    await A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, intervention_id) VALUES (${f.tenantA}, ${pr}, 'sortie', -1, ${i2})`);
    // L'intervention réservataire consomme : imputé sur sa réservation
    await A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, intervention_id) VALUES (${f.tenantA}, ${pr}, 'sortie', -3, ${i1})`);
    const [r1] = await asSystem((tx) => tx`SELECT consumed::float AS c, status FROM part_reservations WHERE id = ${resv}`);
    expect([r1!.c, r1!.status]).toEqual([3, "active"]);
    // Validation : reliquat libéré, réservation figée
    await A(f.users.adminA, (tx) => tx`UPDATE interventions SET status = 'terminee', result = 'conforme' WHERE id = ${i1}`);
    await A(f.users.adminA, (tx) => tx`UPDATE interventions SET status = 'validee' WHERE id = ${i1}`);
    const [r2] = await asSystem((tx) => tx`SELECT status FROM part_reservations WHERE id = ${resv}`);
    expect(r2!.status).toBe("liberee");
    await expect(A(f.users.techA, (tx) => tx`UPDATE part_reservations SET quantity = 2 WHERE id = ${resv}`)).rejects.toThrow(/close/);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO part_reservations (tenant_id, intervention_id, part_id, quantity) VALUES (${f.tenantA}, ${i1}, ${pr}, 1)`)).rejects.toThrow(/validée ou annulée/);
    // Libération manuelle d'une réservation active ; hors périmètre : refusé
    const r3 = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO part_reservations (id, tenant_id, intervention_id, part_id, quantity) VALUES (${r3}, ${f.tenantA}, ${i2}, ${pr}, 1)`);
    await A(f.users.techA, (tx) => tx`UPDATE part_reservations SET status = 'liberee' WHERE id = ${r3}`);
    const i3 = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on) VALUES (${i3}, ${f.tenantA}, ${p2}, ${["corrective"]}, 'Autre base', current_date)`);
    await A(f.users.adminA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id) VALUES (${f.tenantA}, ${pr}, 'entree', 2, ${p2})`);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO part_reservations (tenant_id, intervention_id, part_id, quantity) VALUES (${f.tenantA}, ${i3}, ${pr}, 1)`)).rejects.toThrow(/row-level security/);
  });
});
