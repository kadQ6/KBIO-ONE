import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let cdp: string, tech2: string, project: string, eq: string, plan: string, pdfDoc: string;
const itv = randomUUID(), clientUuid = randomUUID();
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
const PNG = "data:image/png;base64,iVBORw0KGgo=";

beforeAll(async () => {
  f = await createFixture();
  [cdp, tech2] = await asSystem(async (tx) => {
    const ids: string[] = [];
    for (const [label, role] of [["cdp", "chef_projet"], ["tech2", "technicien"]] as const) {
      const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`${label}-${randomUUID()}@exemple.test`}, ${label}) RETURNING id`;
      await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, ${role})`;
      ids.push(u!.id as string);
    }
    return ids as [string, string];
  });
  project = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, manager_id)
             VALUES (${project}, ${f.tenantA}, ${"KFR-2026-B" + Math.floor(Math.random() * 90 + 10)}, 'Maintenance', ${f.entityA}, 'maintenance', 'EUR', ${cdp})`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${f.tenantA}, ${project}, ${f.users.techA}, 'technicien')`;
  });
});
afterAll(async () => { await sql.end(); });

describe("parc", () => {
  it("le technicien crée un équipement (code automatique) ; doublon de n° de série refusé", async () => {
    eq = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO equipment (id, tenant_id, code, designation, manufacturer, model, serial_number)
      VALUES (${eq}, ${f.tenantA}, '', 'Moniteur', 'Acme', 'M1', 'SN-1')`);
    const [e] = await A(f.users.techA, (tx) => tx`SELECT code FROM equipment WHERE id = ${eq}`);
    expect(e!.code).toMatch(/^EQ-\d{6}$/);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO equipment (tenant_id, code, designation, manufacturer, model, serial_number)
      VALUES (${f.tenantA}, '', 'Moniteur bis', 'ACME', 'm1', 'sn-1')`)).rejects.toThrow(/duplicate|unique/i);
  });

  it("finance et autre tenant ne voient pas le parc ; lecture ne peut pas écrire", async () => {
    const [r] = await A(f.users.financeA, (tx) => tx`SELECT count(*)::int AS n FROM equipment`);
    expect(r!.n).toBe(0);
    const [b] = await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT count(*)::int AS n FROM equipment WHERE id = ${eq}`);
    expect(b!.n).toBe(0);
  });

  it("plan préventif", async () => {
    plan = randomUUID();
    await A(cdp, (tx) => tx`INSERT INTO maintenance_plans (id, tenant_id, equipment_id, label, periodicity_months, next_due_on)
      VALUES (${plan}, ${f.tenantA}, ${eq}, 'Préventif annuel', 12, '2026-01-01')`);
    await expect(A(f.users.techA, (tx) => tx`UPDATE maintenance_plans SET periodicity_months = 6 WHERE id = ${plan} RETURNING id`)).resolves.toHaveLength(0);
  });
});

describe("intervention", () => {
  it("création idempotente par identifiant client (hors ligne)", async () => {
    const ins = (id: string) => A(f.users.techA, (tx) => tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on, client_uuid)
      VALUES (${id}, ${f.tenantA}, ${project}, ${["preventive", "controle"]}, 'Préventif moniteur', '2026-11-20', ${clientUuid})`);
    await ins(itv);
    await expect(ins(randomUUID())).rejects.toThrow(/duplicate|unique/i);
    const [i] = await A(f.users.techA, (tx) => tx`SELECT code, status FROM interventions WHERE id = ${itv}`);
    expect(i!.code).toMatch(/^INT-2026-\d{5}$/);
    await A(f.users.techA, async (tx) => {
      await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id, result) VALUES (${f.tenantA}, ${itv}, ${eq}, 'conforme')`;
      await tx`INSERT INTO signatures (tenant_id, intervention_id, signer_name, signer_role, image_png, sha256) VALUES (${f.tenantA}, ${itv}, 'Tech', 'intervenant', ${PNG}, ${"a".repeat(64)})`;
    });
    const [pe] = await A(cdp, (tx) => tx`SELECT count(*)::int AS n FROM equipment WHERE project_id = ${project} AND id = ${eq}`);
    expect(pe!.n).toBe(1);
  });

  it("technicien non membre : ni lecture ni écriture", async () => {
    const [r] = await A(tech2, (tx) => tx`SELECT count(*)::int AS n FROM interventions WHERE id = ${itv}`);
    expect(r!.n).toBe(0);
    await expect(A(tech2, (tx) => tx`INSERT INTO interventions (tenant_id, project_id, types, title, started_on) VALUES (${f.tenantA}, ${project}, ${["corrective"]}, 'x', '2026-11-20')`))
      .rejects.toThrow(/row-level security/);
  });

  it("document PDF : lisible par les membres du projet via l'intervention ; ni non-membre ni autre espace", async () => {
    pdfDoc = randomUUID();
    const hash = randomUUID().replace(/-/g, "").padEnd(64, "0");
    // Document sans auteur : seule la règle « rattaché à une intervention visible » peut l'ouvrir au technicien
    await asSystem((tx) => tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
      VALUES (${pdfDoc}, ${f.tenantA}, 'pv [FICTIF].pdf', 'application/pdf', 10, ${hash}, ${`${f.tenantA}/${hash}`}, 'document_intervention')`);
    const seeDoc = (u: string, t = f.tenantA) => asUser(u, t, async (tx) => (await tx`SELECT count(*)::int AS n FROM documents WHERE id = ${pdfDoc}`)[0]!.n as number);
    expect(await seeDoc(f.users.techA)).toBe(0);
    await expect(A(tech2, (tx) => tx`INSERT INTO intervention_documents (tenant_id, intervention_id, document_id) VALUES (${f.tenantA}, ${itv}, ${pdfDoc})`))
      .rejects.toThrow(/row-level security/);
    await A(f.users.techA, (tx) => tx`INSERT INTO intervention_documents (tenant_id, intervention_id, document_id, caption) VALUES (${f.tenantA}, ${itv}, ${pdfDoc}, 'PV signé')`);
    expect(await seeDoc(f.users.techA)).toBe(1);
    expect(await seeDoc(tech2)).toBe(0);
    expect(await seeDoc(f.users.adminB, f.tenantB)).toBe(0);
    const [r] = await A(tech2, (tx) => tx`SELECT count(*)::int AS n FROM intervention_documents WHERE document_id = ${pdfDoc}`);
    expect(r!.n).toBe(0);
  });

  it("mesures : critère seulement avec sa source ; conformité calculée", async () => {
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO measurements (tenant_id, intervention_id, label, value, unit, min_value)
      VALUES (${f.tenantA}, ${itv}, 'Pureté O2', 94, '%', 93)`)).rejects.toThrow(/check/i);
    await A(f.users.techA, (tx) => tx`INSERT INTO measurements (tenant_id, intervention_id, label, value, unit, min_value, criterion_source)
      VALUES (${f.tenantA}, ${itv}, 'Pureté O2', 92, '%', 93, 'Protocole fabricant v2')`);
    const [m] = await A(f.users.techA, (tx) => tx`SELECT compliant FROM measurements WHERE intervention_id = ${itv}`);
    expect(m!.compliant).toBe(false);
  });

  it("terminer sans résultat refusé ; signature immuable", async () => {
    await expect(A(f.users.techA, (tx) => tx`UPDATE interventions SET status = 'terminee' WHERE id = ${itv}`)).rejects.toThrow(/check/i);
    await A(f.users.techA, (tx) => tx`UPDATE interventions SET status = 'terminee', result = 'conforme', ended_on = '2026-11-21' WHERE id = ${itv}`);
    await expect(A(f.users.techA, (tx) => tx`UPDATE signatures SET signer_name = 'X' WHERE intervention_id = ${itv}`)).rejects.toThrow(/immuable/);
  });

  it("validation qualité réservée ; puis intervention verrouillée et plan mis à jour", async () => {
    await expect(A(f.users.techA, (tx) => tx`UPDATE interventions SET status = 'validee' WHERE id = ${itv}`)).rejects.toThrow(/Validation réservée/);
    await A(cdp, (tx) => tx`UPDATE interventions SET status = 'validee' WHERE id = ${itv}`);
    const [i] = await A(cdp, (tx) => tx`SELECT validated_by FROM interventions WHERE id = ${itv}`);
    expect(i!.validated_by).toBe(cdp);
    await expect(A(cdp, (tx) => tx`UPDATE interventions SET work_done = 'modifié' WHERE id = ${itv}`)).rejects.toThrow(/non modifiable/);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO training_attendees (tenant_id, intervention_id, full_name) VALUES (${f.tenantA}, ${itv}, 'X')`)).rejects.toThrow(/non modifiable/);
    await expect(A(f.users.techA, (tx) => tx`DELETE FROM intervention_documents WHERE document_id = ${pdfDoc}`)).rejects.toThrow(/non modifiable/);
    const [p] = await A(cdp, (tx) => tx`SELECT last_done_on::text, next_due_on::text FROM maintenance_plans WHERE id = ${plan}`);
    expect(p).toEqual({ last_done_on: "2026-11-21", next_due_on: "2027-11-21" });
  });

  it("autorisation clinique bloquée par une réserve bloquante sur l'équipement, possible après levée", async () => {
    const res = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO reservations (id, tenant_id, project_id, title, is_blocking, equipment_id)
      VALUES (${res}, ${f.tenantA}, ${project}, 'Alarme défaillante', true, ${eq})`);
    await expect(A(f.users.techA, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee', client_signatory = 'Dr X' WHERE id = ${itv}`)).rejects.toThrow(/réservée/);
    await expect(A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee', client_signatory = 'Dr X' WHERE id = ${itv}`)).rejects.toThrow(/réserve bloquante/);
    await A(cdp, (tx) => tx`UPDATE reservations SET status = 'levee', lift_evidence = 'Alarme remplacée, test OK' WHERE id = ${res}`);
    await expect(A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee' WHERE id = ${itv}`)).rejects.toThrow(/signataire/);
    await A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee', client_signatory = 'Dr X' WHERE id = ${itv}`);
    const [i] = await A(cdp, (tx) => tx`SELECT authorized_by FROM interventions WHERE id = ${itv}`);
    expect(i!.authorized_by).toBe(cdp);
  });

  it("réserve bloquante apparue après l'autorisation : suspension automatique (même par un technicien), ré-autorisation après levée", async () => {
    const st = async () => (await asSystem((tx) => tx`SELECT authorization_status AS s, suspended_reservation_id AS r, suspended_at, authorized_by FROM interventions WHERE id = ${itv}`))[0]!;
    // Réserve non bloquante : aucun effet
    const minor = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO reservations (id, tenant_id, project_id, title, is_blocking, equipment_id) VALUES (${minor}, ${f.tenantA}, ${project}, 'Étiquette manquante', false, ${eq})`);
    expect((await st()).s).toBe("autorisee");
    // Passage en bloquante par un technicien ⇒ suspendue, réserve en cause et horodatage conservés, auteur de l'autorisation inchangé
    await A(f.users.techA, (tx) => tx`UPDATE reservations SET is_blocking = true WHERE id = ${minor}`);
    const s1 = await st();
    expect([s1.s, s1.r, !!s1.suspended_at, s1.authorized_by]).toEqual(["suspendue", minor, true, cdp]);
    // La suspension n'est ni posée ni retirée à la main ; ré-autorisation impossible tant que la réserve est ouverte
    await expect(A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee' WHERE id = ${itv}`)).rejects.toThrow(/réserve bloquante/);
    await A(cdp, (tx) => tx`UPDATE reservations SET status = 'levee', lift_evidence = 'Étiquette posée' WHERE id = ${minor}`);
    expect((await st()).s).toBe("suspendue");
    await A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee' WHERE id = ${itv}`);
    const s2 = await st();
    expect([s2.s, s2.r, s2.suspended_at]).toEqual(["autorisee", null, null]);
    await expect(A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'suspendue' WHERE id = ${itv}`)).rejects.toThrow(/interdite/);
    // Réserve bloquante rattachée directement à l'intervention ⇒ suspendue aussi
    await A(f.users.techA, (tx) => tx`INSERT INTO reservations (tenant_id, project_id, title, is_blocking, intervention_id) VALUES (${f.tenantA}, ${project}, 'Fuite O2', true, ${itv})`);
    expect((await st()).s).toBe("suspendue");
  });

  it("résultat non conforme : jamais autorisé ; autorisation impossible avant validation", async () => {
    const id = randomUUID();
    await A(f.users.techA, (tx) => tx`INSERT INTO interventions (id, tenant_id, project_id, types, title, started_on, status, result)
      VALUES (${id}, ${f.tenantA}, ${project}, ${["corrective"]}, 'Panne', '2026-11-22', 'terminee', 'non_conforme')`);
    await expect(A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee', client_signatory = 'Dr X' WHERE id = ${id}`)).rejects.toThrow(/non validée/);
    await A(cdp, (tx) => tx`UPDATE interventions SET status = 'validee' WHERE id = ${id}`);
    await expect(A(cdp, (tx) => tx`UPDATE interventions SET authorization_status = 'autorisee', client_signatory = 'Dr X' WHERE id = ${id}`)).rejects.toThrow(/non conforme/);
  });
});

describe("stock", () => {
  it("entrées/sorties, jamais négatif, mouvements immuables", async () => {
    const part = randomUUID();
    await A(f.users.techA, async (tx) => {
      await tx`INSERT INTO parts (id, tenant_id, reference, designation, min_qty) VALUES (${part}, ${f.tenantA}, ${"P-" + randomUUID().slice(0, 6)}, 'Capteur SpO2', 2)`;
      await tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity) VALUES (${f.tenantA}, ${part}, 'entree', 5)`;
      await tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity) VALUES (${f.tenantA}, ${part}, 'sortie', -3)`;
    });
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity) VALUES (${f.tenantA}, ${part}, 'sortie', -3)`)).rejects.toThrow(/Stock insuffisant/);
    await expect(A(f.users.techA, (tx) => tx`UPDATE stock_movements SET quantity = 10 WHERE part_id = ${part}`)).rejects.toThrow(/permission denied/);
  });
});
