import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

/** Cycle de vie équipement en 9 états (migration 0040) : séquence, preuves, décision humaine habilitée. */
let f: Fixture;
let cdp: string, project: string, eq: string, site: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
const step = (u: string, stage: string, extra: { note?: string; itv?: string } = {}) => A(u, (tx) => tx`
  INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, note, evidence_intervention_id)
  VALUES (${f.tenantA}, ${eq}, ${stage}, ${extra.note ?? null}, ${extra.itv ?? null})`);
const stage = async () => (await sql`SELECT lifecycle_stage, status, commissioned_on FROM equipment WHERE id = ${eq}`)[0]!;

/** Intervention validée (par le chef de projet) du type demandé, portant sur l'équipement. */
async function validated(type: string, result = "conforme"): Promise<string> {
  const id = randomUUID();
  await A(f.users.techA, async (tx) => {
    await tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on) VALUES (${id}, ${f.tenantA}, ${project}, ${[type]}, ${`[FICTIF] ${type}`}, '2026-11-20')`;
    await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id, result) VALUES (${f.tenantA}, ${id}, ${eq}, ${result})`;
    await tx`UPDATE interventions SET status = 'terminee', result = ${result} WHERE id = ${id}`;
  });
  await A(cdp, (tx) => tx`UPDATE interventions SET status = 'validee' WHERE id = ${id}`);
  return id;
}

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID(); eq = randomUUID(); site = randomUUID();
  cdp = await asSystem(async (tx) => {
    const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`cdp-${randomUUID()}@exemple.test`}, 'cdp') RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, 'chef_projet')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, manager_id)
      VALUES (${project}, ${f.tenantA}, ${"CV-" + randomUUID().slice(0, 6).toUpperCase()}, '[FICTIF] Installation', ${f.entityA}, 'installation', 'EUR', ${u!.id})`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${f.tenantA}, ${project}, ${f.users.techA}, 'technicien')`;
    await tx`INSERT INTO sites (id, tenant_id, name) VALUES (${site}, ${f.tenantA}, '[FICTIF] Site CV')`;
    await tx`INSERT INTO equipment (id, tenant_id, code, designation, project_id) VALUES (${eq}, ${f.tenantA}, ${"CV" + randomUUID().slice(0, 6)}, '[FICTIF] Échographe', ${project})`;
    return u!.id as string;
  });
});
afterAll(async () => { await sql.end(); });

describe("cycle de vie équipement", () => {
  it("l'état ne se modifie pas directement", async () => {
    await expect(A(f.users.techA, (tx) => tx`UPDATE equipment SET lifecycle_stage = 'autorise' WHERE id = ${eq}`)).rejects.toThrow(/uniquement par une étape/);
  });

  it("séquence imposée ; affectation exige un site ; prérequis exigent un commentaire", async () => {
    await expect(step(f.users.techA, "installe")).rejects.toThrow(/étape non autorisée/);
    await step(f.users.techA, "commande");
    await step(f.users.techA, "receptionne");
    await expect(step(f.users.techA, "affecte")).rejects.toThrow(/site d'affectation/);
    await asSystem((tx) => tx`UPDATE equipment SET site_id = ${site} WHERE id = ${eq}`);
    await step(f.users.techA, "affecte");
    await expect(step(f.users.techA, "prerequis_valides")).rejects.toThrow(/commentaire requis/);
    await step(f.users.techA, "prerequis_valides", { note: "Alimentation 230 V et réseau vérifiés [FICTIF]" });
    expect((await stage()).lifecycle_stage).toBe("prerequis_valides");
  });

  it("installation, MES et formation exigent une intervention validée du bon type sur l'équipement", async () => {
    await expect(step(f.users.techA, "installe")).rejects.toThrow(/intervention validée requise/);
    const mes = await validated("mes");
    await expect(step(f.users.techA, "installe", { itv: mes })).rejects.toThrow(/intervention validée requise \(installation\)/);
    await step(f.users.techA, "installe", { itv: await validated("installation") });
    await expect(step(f.users.techA, "mis_en_service", { itv: await validated("mes", "non_conforme") })).rejects.toThrow(/intervention validée requise/);
    await step(f.users.techA, "mis_en_service", { itv: mes });
    expect((await stage()).commissioned_on).not.toBeNull();
    await step(f.users.techA, "forme", { itv: await validated("formation") });
  });

  it("autorisation : décision humaine habilitée, bloquée par une réserve bloquante", async () => {
    await expect(step(f.users.techA, "autorise")).rejects.toThrow(/personnes habilitées/);
    const r = randomUUID();
    await asSystem((tx) => tx`INSERT INTO reservations (id, tenant_id, project_id, equipment_id, title, is_blocking) VALUES (${r}, ${f.tenantA}, ${project}, ${eq}, '[FICTIF] Capot fissuré', true)`);
    await expect(step(cdp, "autorise")).rejects.toThrow(/réserve bloquante/);
    await asSystem((tx) => tx`UPDATE reservations SET is_blocking = false WHERE id = ${r}`);
    await step(cdp, "autorise");
    const s = await stage();
    expect(s.lifecycle_stage).toBe("autorise");
    expect(s.status).toBe("en_service");
    const [ev] = await sql`SELECT decided_by, from_stage FROM equipment_lifecycle_events WHERE equipment_id = ${eq} AND stage = 'autorise'`;
    expect(ev!.decided_by).toBe(cdp);
    expect(ev!.from_stage).toBe("forme");
  });

  it("maintenance puis retour en exploitation par nouvelle autorisation ; journal en ajout seul", async () => {
    await step(f.users.techA, "en_maintenance", { note: "Préventif annuel [FICTIF]" });
    expect((await stage()).status).toBe("en_maintenance");
    await expect(step(f.users.techA, "autorise")).rejects.toThrow(/personnes habilitées/);
    await step(f.users.adminA, "autorise");
    await expect(A(f.users.adminA, (tx) => tx`DELETE FROM equipment_lifecycle_events WHERE equipment_id = ${eq}`)).rejects.toThrow(/permission denied/);
    await expect(A(f.users.adminA, (tx) => tx`UPDATE equipment_lifecycle_events SET note = 'x' WHERE equipment_id = ${eq}`)).rejects.toThrow(/permission denied/);
    expect((await A(f.users.adminB, (tx) => tx`SELECT id FROM equipment_lifecycle_events WHERE equipment_id = ${eq}`)).length).toBe(0);
    expect((await sql`SELECT count(*)::int AS n FROM equipment_lifecycle_events WHERE equipment_id = ${eq}`)[0]!.n).toBe(10);
  });

  it("équipement critique : la levée d'une réserve bloquante ne rétablit pas l'autorisation, réautorisation humaine motivée (0057)", async () => {
    const hold = async () => (await sql`SELECT clinical_hold_reservation_id AS r FROM equipment WHERE id = ${eq}`)[0]!.r as string | null;
    const reserve = async () => {
      const r = randomUUID();
      await A(f.users.techA, (tx) => tx`INSERT INTO reservations (id, tenant_id, project_id, equipment_id, title, is_blocking) VALUES (${r}, ${f.tenantA}, ${project}, ${eq}, '[FICTIF] Alarme défaillante', true)`);
      return r;
    };
    const lift = (r: string) => A(cdp, (tx) => tx`UPDATE reservations SET status = 'levee', lift_evidence = '[FICTIF] Carte remplacée, essai OK' WHERE id = ${r}`);
    // Non critique (moyenne) : comportement inchangé, aucune suspension posée
    const r0 = await reserve();
    expect(await hold()).toBeNull();
    await lift(r0);
    await expect(step(cdp, "autorise", { note: "x" })).rejects.toThrow(/étape non autorisée/);
    // Critique : suspension posée par la réserve, conservée après levée
    await asSystem((tx) => tx`UPDATE equipment SET criticality = 'vitale' WHERE id = ${eq}`);
    const r1 = await reserve();
    expect(await hold()).toBe(r1);
    await expect(step(cdp, "autorise", { note: "x" })).rejects.toThrow(/réserve bloquante/);
    await lift(r1);
    expect(await hold()).toBe(r1);
    // Jamais retirée à la main
    await expect(A(f.users.adminA, (tx) => tx`UPDATE equipment SET clinical_hold_reservation_id = NULL, clinical_hold_at = NULL WHERE id = ${eq}`)).rejects.toThrow(/Suspension clinique/);
    // Réautorisation : habilitée et motivée
    await expect(step(f.users.techA, "autorise", { note: "x" })).rejects.toThrow(/personnes habilitées/);
    await expect(step(cdp, "autorise")).rejects.toThrow(/décision motivée requise/);
    await step(cdp, "autorise", { note: "Réserve levée, essais fonctionnels conformes : remise en exploitation [FICTIF]" });
    expect(await hold()).toBeNull();
    const [ev] = await sql`SELECT from_stage, decided_by FROM equipment_lifecycle_events WHERE equipment_id = ${eq} ORDER BY created_at DESC LIMIT 1`;
    expect(ev).toMatchObject({ from_stage: "autorise", decided_by: cdp });
    // Sans suspension, « Autorisé » → « Autorisé » reste interdit
    await expect(step(cdp, "autorise", { note: "x" })).rejects.toThrow(/étape non autorisée/);
  });
});
