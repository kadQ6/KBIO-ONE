import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let p1: string, p2: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });

const itvOn = async (project: string, day = "2026-11-20") => {
  const id = randomUUID();
  await A(f.users.adminA, (tx) => tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on) VALUES (${id}, ${f.tenantA}, ${project}, ${["preventive"]}, 'Préventif [FICTIF]', ${day})`);
  return id;
};

beforeAll(async () => {
  f = await createFixture();
  p1 = randomUUID(); p2 = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency) VALUES
      (${p1}, ${f.tenantA}, ${"R1-" + randomUUID().slice(0, 6).toUpperCase()}, 'Base R1', ${f.entityA}, 'maintenance', 'EUR'),
      (${p2}, ${f.tenantA}, ${"R2-" + randomUUID().slice(0, 6).toUpperCase()}, 'Base R2', ${f.entityA}, 'maintenance', 'EUR')`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${f.tenantA}, ${p1}, ${f.users.techA}, 'membre')`;
  });
});

describe("GMAO — référentiels d'intervention", () => {
  it("techniciens : gérés par le responsable de la base ; heures saisies sur l'intervention, technicien de la même base et actif", async () => {
    const t1 = randomUUID(), t2 = randomUUID(), t3 = randomUUID();
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO gmao_technicians (tenant_id, project_id, full_name) VALUES (${f.tenantA}, ${p1}, 'X')`)).rejects.toThrow(/row-level security/);
    await A(f.users.adminA, (tx) => tx`INSERT INTO gmao_technicians (id, tenant_id, project_id, full_name, hourly_rate, skills) VALUES
      (${t1}, ${f.tenantA}, ${p1}, 'Tech Un [FICTIF]', 45, ${["imagerie"]}), (${t2}, ${f.tenantA}, ${p2}, 'Tech Deux [FICTIF]', 50, '{}'),
      (${t3}, ${f.tenantA}, ${p1}, 'Tech Trois [FICTIF]', null, '{}')`);
    await A(f.users.adminA, (tx) => tx`UPDATE gmao_technicians SET active = false WHERE id = ${t3}`);
    const itv = await itvOn(p1);
    await A(f.users.techA, (tx) => tx`INSERT INTO intervention_workers (tenant_id, intervention_id, technician_id, hours) VALUES (${f.tenantA}, ${itv}, ${t1}, 2.5)`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO intervention_workers (tenant_id, intervention_id, technician_id, hours) VALUES (${f.tenantA}, ${itv}, ${t2}, 1)`)).rejects.toThrow(/autre base/);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO intervention_workers (tenant_id, intervention_id, technician_id, hours) VALUES (${f.tenantA}, ${itv}, ${t3}, 1)`)).rejects.toThrow(/inactif/);
  });

  it("checklist : copie figée du protocole, mesure → conformité calculée, non-conforme commenté, intervention terminée seulement si complète", async () => {
    const proto = randomUUID();
    await A(f.users.adminA, async (tx) => {
      await tx`INSERT INTO gmao_protocols (id, tenant_id, project_id, name, intervention_type, revision) VALUES (${proto}, ${f.tenantA}, ${p1}, 'Préventif moniteur [FICTIF]', 'preventive', 'A')`;
      await tx`INSERT INTO gmao_protocol_items (tenant_id, protocol_id, position, label, kind, unit, min_value, max_value, criterion_source) VALUES
        (${f.tenantA}, ${proto}, 1, 'Inspection visuelle', 'check', null, null, null, null),
        (${f.tenantA}, ${proto}, 2, 'Courant de fuite', 'mesure', 'µA', null, 100, 'Critère fabricant [FICTIF]')`;
    });
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO gmao_protocol_items (tenant_id, protocol_id, label, kind, max_value) VALUES (${f.tenantA}, ${proto}, 'Sans source', 'mesure', 5)`)).rejects.toThrow(/check/);
    const itv = await itvOn(p1);
    const cl = randomUUID();
    await A(f.users.techA, async (tx) => {
      await tx`INSERT INTO intervention_checklists (id, tenant_id, intervention_id, protocol_id, protocol_name) VALUES (${cl}, ${f.tenantA}, ${itv}, ${proto}, 'Préventif moniteur [FICTIF]')`;
      await tx`INSERT INTO checklist_results (tenant_id, checklist_id, intervention_id, position, label, kind, unit, min_value, max_value, criterion_source, required)
        SELECT tenant_id, ${cl}, ${itv}, position, label, kind, unit, min_value, max_value, criterion_source, required FROM gmao_protocol_items WHERE protocol_id = ${proto}`;
    });
    await expect(A(f.users.techA, (tx) => tx`UPDATE interventions SET status = 'terminee', result = 'conforme' WHERE id = ${itv}`)).rejects.toThrow(/Checklist incomplète/);
    const res = await asSystem((tx) => tx`SELECT id, kind FROM checklist_results WHERE checklist_id = ${cl} ORDER BY position`);
    const [check, mesure] = res.map((r) => String(r.id)) as [string, string];
    await expect(A(f.users.techA, (tx) => tx`UPDATE checklist_results SET outcome = 'nok' WHERE id = ${check}`)).rejects.toThrow(/Commentaire requis/);
    await A(f.users.techA, (tx) => tx`UPDATE checklist_results SET outcome = 'ok' WHERE id = ${check}`);
    // Mesure : conformité calculée même si « ok » est demandé ; critère figé non modifiable
    await A(f.users.techA, (tx) => tx`UPDATE checklist_results SET value = 150, outcome = 'ok', max_value = 1000 WHERE id = ${mesure}`);
    const [m] = await asSystem((tx) => tx`SELECT outcome, max_value::float AS max FROM checklist_results WHERE id = ${mesure}`);
    expect(m).toEqual({ outcome: "nok", max: 100 });
    await A(f.users.techA, (tx) => tx`UPDATE interventions SET status = 'terminee', result = 'non_conforme' WHERE id = ${itv}`);
    await A(f.users.adminA, (tx) => tx`UPDATE interventions SET status = 'validee' WHERE id = ${itv}`);
    await expect(A(f.users.adminA, (tx) => tx`UPDATE checklist_results SET comment = 'après coup' WHERE id = ${check}`)).rejects.toThrow(/validée/);
  });

  it("ECME : étalonnage tracé → validité ; usage refusé hors validité ou non conforme ; échéance figée sur l'intervention", async () => {
    const tool = randomUUID(), code = "ECME-" + randomUUID().slice(0, 6).toUpperCase();
    await A(f.users.techA, (tx) => tx`INSERT INTO tools (id, tenant_id, project_id, code, kind, designation) VALUES (${tool}, ${f.tenantA}, ${p1}, ${code}, 'ecme', 'Analyseur de sécurité électrique [FICTIF]')`);
    const itv = await itvOn(p1, "2026-11-20");
    const use = (i: string) => A(f.users.techA, (tx) => tx`INSERT INTO intervention_tools (tenant_id, intervention_id, tool_id) VALUES (${f.tenantA}, ${i}, ${tool})`);
    await expect(use(itv)).rejects.toThrow(/hors validité/);
    await A(f.users.techA, (tx) => tx`INSERT INTO tool_calibrations (tenant_id, tool_id, calibrated_on, due_on, certificate_ref, result) VALUES (${f.tenantA}, ${tool}, '2025-11-01', '2026-11-01', 'CERT-1 [FICTIF]', 'conforme')`);
    await expect(use(itv)).rejects.toThrow(/hors validité/);
    await A(f.users.techA, (tx) => tx`INSERT INTO tool_calibrations (tenant_id, tool_id, calibrated_on, due_on, certificate_ref, result) VALUES (${f.tenantA}, ${tool}, '2026-11-10', '2027-11-10', 'CERT-2 [FICTIF]', 'conforme')`);
    await use(itv);
    const [u] = await asSystem((tx) => tx`SELECT calibration_due_on::text AS d FROM intervention_tools WHERE intervention_id = ${itv}`);
    expect(u!.d).toBe("2027-11-10");
    await A(f.users.techA, (tx) => tx`INSERT INTO tool_calibrations (tenant_id, tool_id, calibrated_on, due_on, certificate_ref, result) VALUES (${f.tenantA}, ${tool}, '2026-11-25', '2027-11-25', 'CERT-3 [FICTIF]', 'non_conforme')`);
    const [t] = await asSystem((tx) => tx`SELECT status, calibration_due_on FROM tools WHERE id = ${tool}`);
    expect(t).toEqual({ status: "hors_service", calibration_due_on: null });
    await expect(use(await itvOn(p1, "2026-11-26"))).rejects.toThrow(/indisponible/);
    // Instrument d'une base non accessible : invisible et non étalonnable
    const hidden = randomUUID();
    await A(f.users.adminA, (tx) => tx`INSERT INTO tools (id, tenant_id, project_id, code, designation) VALUES (${hidden}, ${f.tenantA}, ${p2}, ${"H-" + code}, 'Autre base [FICTIF]')`);
    expect(await A(f.users.techA, (tx) => tx`SELECT id FROM tools WHERE id = ${hidden}`)).toHaveLength(0);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO tool_calibrations (tenant_id, tool_id, calibrated_on, due_on, certificate_ref, result) VALUES (${f.tenantA}, ${hidden}, '2026-11-10', '2027-11-10', 'C', 'conforme')`)).rejects.toThrow(/row-level security/);
  });
});
