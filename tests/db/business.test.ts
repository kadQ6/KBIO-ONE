import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let cdp: string;
let opp: string;

const setStage = (stage: string, reason = "") => asUser(cdp, f.tenantA, async (tx) => {
  await tx`SELECT set_config('app.reason', ${reason}, true)`;
  return tx`UPDATE opportunities SET stage = ${stage} WHERE id = ${opp}`;
});

beforeAll(async () => {
  f = await createFixture();
  cdp = await asSystem(async (tx) => {
    const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`cdp-${randomUUID()}@exemple.test`}, 'cdp') RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, 'chef_projet')`;
    return u!.id as string;
  });
  opp = randomUUID();
  await asUser(cdp, f.tenantA, (tx) => tx`
    INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency, project_type, owner_id)
    VALUES (${opp}, ${f.tenantA}, 'Fourniture 10 moniteurs', ${f.entityA}, 'EUR', 'vente', ${cdp})`);
});
afterAll(async () => { await sql.end(); });

describe("workflow opportunité", () => {
  it("historise la création et refuse un saut d'étape", async () => {
    await expect(setStage("chiffrage")).rejects.toThrow(/Transition interdite/);
    const h = await asUser(cdp, f.tenantA, (tx) => tx`SELECT to_stage FROM opportunity_stage_history WHERE opportunity_id = ${opp}`);
    expect(h.map((x) => x.to_stage)).toEqual(["detecte"]);
  });

  it("Go/No-Go : consultation impossible sans décision Go", async () => {
    await setStage("qualifie");
    await setStage("go_nogo");
    await expect(setStage("consultation")).rejects.toThrow(/Go requise/);
    await asUser(cdp, f.tenantA, (tx) => tx`UPDATE opportunities SET go_decision = 'go', go_rationale = 'Financement acquis' WHERE id = ${opp}`);
    await setStage("consultation", "Go validé en comité");
  });

  it("offre envoyée impossible sans offre validée", async () => {
    await setStage("chiffrage");
    await expect(setStage("offre_envoyee")).rejects.toThrow(/Offre validée requise/);
  });

  it("une version d'offre validée est immuable", async () => {
    const pid = randomUUID(), vid = randomUUID();
    await asUser(cdp, f.tenantA, async (tx) => {
      await tx`INSERT INTO proposals (id, tenant_id, opportunity_id, title) VALUES (${pid}, ${f.tenantA}, ${opp}, 'Offre')`;
      await tx`INSERT INTO proposal_versions (id, tenant_id, proposal_id, version_no, currency) VALUES (${vid}, ${f.tenantA}, ${pid}, 1, 'EUR')`;
      await tx`INSERT INTO proposal_lines (tenant_id, version_id, line_no, designation, quantity, unit_purchase, purchase_currency, margin_pct)
               VALUES (${f.tenantA}, ${vid}, 1, 'Moniteur', 10, 1000, 'EUR', 20)`;
      await tx`UPDATE proposal_versions SET status = 'validee', validated_by = ${cdp}, validated_at = now(), total_cost = 10000, total_price = 12500 WHERE id = ${vid}`;
    });
    await expect(asUser(cdp, f.tenantA, (tx) => tx`UPDATE proposal_versions SET notes = 'x' WHERE id = ${vid}`)).rejects.toThrow(/immuable/);
    await expect(asUser(cdp, f.tenantA, (tx) => tx`UPDATE proposal_lines SET margin_pct = 5 WHERE version_id = ${vid}`)).rejects.toThrow(/immuable/);
    await expect(asUser(cdp, f.tenantA, (tx) => tx`DELETE FROM proposal_versions WHERE id = ${vid}`)).rejects.toThrow(/immuable/);
  });

  it("perdu exige un motif", async () => {
    await expect(setStage("perdu")).rejects.toThrow(/Motif requis/);
  });

  it("conversion : refusée avant 'gagné', puis idempotente et figée", async () => {
    await expect(asUser(cdp, f.tenantA, (tx) => tx`SELECT app.convert_opportunity(${opp}) AS id`)).rejects.toThrow(/gagnée/);
    await setStage("offre_envoyee");
    await setStage("gagne", "Attribution reçue");
    const [a] = await asUser(cdp, f.tenantA, (tx) => tx`SELECT app.convert_opportunity(${opp}) AS id`);
    const [b] = await asUser(cdp, f.tenantA, (tx) => tx`SELECT app.convert_opportunity(${opp}) AS id`);
    expect(a!.id).toBe(b!.id);
    const projects = await asUser(cdp, f.tenantA, (tx) => tx`SELECT id, code, source_proposal_version_id FROM projects WHERE source_opportunity_id = ${opp}`);
    expect(projects).toHaveLength(1);
    expect(projects[0]!.source_proposal_version_id).not.toBeNull();
    const journal = await asUser(cdp, f.tenantA, (tx) => tx`SELECT kind FROM activities WHERE project_id = ${a!.id}`);
    expect(journal.map((j) => j.kind)).toEqual(["decision"]);
  });

  it("conversions concurrentes : un seul projet", async () => {
    const o2 = randomUUID();
    await asUser(cdp, f.tenantA, async (tx) => {
      await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency) VALUES (${o2}, ${f.tenantA}, 'O2', ${f.entityA}, 'EUR')`;
      const pid = randomUUID(), vid = randomUUID();
      await tx`INSERT INTO proposals (id, tenant_id, opportunity_id, title) VALUES (${pid}, ${f.tenantA}, ${o2}, 'Offre')`;
      await tx`INSERT INTO proposal_versions (id, tenant_id, proposal_id, version_no, currency, status, validated_by, total_price) VALUES (${vid}, ${f.tenantA}, ${pid}, 1, 'EUR', 'validee', ${cdp}, 1)`;
    });
    for (const s of ["qualifie", "go_nogo"]) await asUser(cdp, f.tenantA, (tx) => tx`UPDATE opportunities SET stage = ${s} WHERE id = ${o2}`);
    await asUser(cdp, f.tenantA, (tx) => tx`UPDATE opportunities SET go_decision = 'go', stage = 'consultation' WHERE id = ${o2}`);
    for (const s of ["chiffrage", "offre_envoyee", "gagne"]) await asUser(cdp, f.tenantA, (tx) => tx`UPDATE opportunities SET stage = ${s} WHERE id = ${o2}`);
    const ids = await Promise.all([1, 2, 3].map(() => asUser(cdp, f.tenantA, (tx) => tx`SELECT app.convert_opportunity(${o2}) AS id`)));
    expect(new Set(ids.map((r) => r[0]!.id)).size).toBe(1);
    const n = await asUser(cdp, f.tenantA, (tx) => tx`SELECT count(*)::int AS n FROM projects WHERE source_opportunity_id = ${o2}`);
    expect(n[0]!.n).toBe(1);
  });
});

describe("accès Business", () => {
  it("technicien et finance n'accèdent pas aux opportunités ni aux devis", async () => {
    for (const u of [f.users.techA, f.users.financeA]) {
      expect(await asUser(u, f.tenantA, (tx) => tx`SELECT id FROM opportunities`)).toHaveLength(0);
      expect(await asUser(u, f.tenantA, (tx) => tx`SELECT id FROM supplier_quotes`)).toHaveLength(0);
    }
  });
  it("un autre tenant ne voit rien et ne peut pas rattacher", async () => {
    expect(await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM opportunities`)).toHaveLength(0);
    await expect(asUser(f.users.adminB, f.tenantB, (tx) => tx`
      INSERT INTO requirements (tenant_id, opportunity_id, line_no, designation, quantity) VALUES (${f.tenantB}, ${opp}, 99, 'x', 1)`)).rejects.toThrow();
  });
  it("appels d'offres dédupliqués par URL et référence", async () => {
    await asUser(cdp, f.tenantA, (tx) => tx`INSERT INTO tenders (tenant_id, title, source_url, reference) VALUES (${f.tenantA}, 'AO 1', 'https://ao.exemple.test/1', 'AO-2026/01')`);
    await expect(asUser(cdp, f.tenantA, (tx) => tx`INSERT INTO tenders (tenant_id, title, source_url) VALUES (${f.tenantA}, 'AO 1 bis', 'HTTPS://ao.exemple.test/1')`)).rejects.toThrow(/duplicate/);
    await expect(asUser(cdp, f.tenantA, (tx) => tx`INSERT INTO tenders (tenant_id, title, reference) VALUES (${f.tenantA}, 'AO', 'ao-2026/01')`)).rejects.toThrow(/duplicate/);
  });
});
