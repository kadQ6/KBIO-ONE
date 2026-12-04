import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

let f: Fixture;
let cdpA: string; let lectureA: string; let dirA: string;
let opp: string;

async function stage(user: string, id: string, to: string, reason = "") {
  return asUser(user, f.tenantA, async (tx) => {
    await tx`SELECT set_config('app.reason', ${reason}, true)`;
    return tx`UPDATE opportunities SET stage = ${to} WHERE id = ${id}`;
  });
}

async function newOpp(user: string, entity = f.entityA, title = "Opportunité test") {
  const id = randomUUID();
  await asUser(user, f.tenantA, async (tx) => {
    const [c] = await tx`SELECT app.next_code('OPP') AS c`;
    await tx`INSERT INTO opportunities (id, tenant_id, code, title, legal_entity_id, currency, owner_id, project_type)
             VALUES (${id}, ${f.tenantA}, ${c!.c}, ${title}, ${entity}, 'EUR', ${user}, 'installation')`;
  });
  return id;
}

beforeAll(async () => {
  f = await createFixture();
  await asSystem(async (tx) => {
    const mk = async (label: string, role: string) => {
      const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`${label}-${randomUUID()}@exemple.test`}, ${label}) RETURNING id`;
      await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, ${role})`;
      return u!.id as string;
    };
    cdpA = await mk("cdpA", "chef_projet");
    lectureA = await mk("lectureA", "lecture");
    dirA = await mk("dirA", "direction");
  });
  opp = await newOpp(cdpA);
});
afterAll(async () => { await sql.end(); });

describe("opportunités : périmètre", () => {
  it("code OPP-AAAA-NNN et historique de création", async () => {
    const rows = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT code FROM opportunities WHERE id = ${opp}`);
    expect(rows[0]!.code).toMatch(/^OPP-\d{4}-\d{3}$/);
    const h = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT from_stage, to_stage, reason FROM opportunity_stage_history WHERE opportunity_id = ${opp}`);
    expect(h).toEqual([{ from_stage: null, to_stage: "detecte", reason: "création" }]);
  });

  it("technicien et finance n'y ont pas accès ; autre tenant non plus", async () => {
    expect(await asUser(f.users.techA, f.tenantA, (tx) => tx`SELECT id FROM opportunities`)).toHaveLength(0);
    expect(await asUser(f.users.financeA, f.tenantA, (tx) => tx`SELECT id FROM opportunities`)).toHaveLength(0);
    expect(await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM opportunities`)).toHaveLength(0);
    expect(await asUser(f.users.adminB, f.tenantA, (tx) => tx`SELECT id FROM opportunities`)).toHaveLength(0);
  });

  it("le lecteur voit mais n'écrit pas", async () => {
    expect(await asUser(lectureA, f.tenantA, (tx) => tx`SELECT id FROM opportunities WHERE id = ${opp}`)).toHaveLength(1);
    const res = await asUser(lectureA, f.tenantA, (tx) => tx`UPDATE opportunities SET title = 'x' WHERE id = ${opp}`);
    expect(res.count).toBe(0);
    await expect(asUser(lectureA, f.tenantA, (tx) => tx`
      INSERT INTO rfqs (tenant_id, opportunity_id, title) VALUES (${f.tenantA}, ${opp}, 'x')`)).rejects.toThrow(/row-level security/);
  });

  it("la restriction d'entité masque les opportunités d'une autre entité", async () => {
    const other = await newOpp(cdpA, f.entityA2, "Opportunité DJ");
    await asSystem(async (tx) => {
      const [m] = await tx`SELECT id FROM memberships WHERE user_id = ${lectureA}`;
      await tx`INSERT INTO membership_entities (tenant_id, membership_id, legal_entity_id) VALUES (${f.tenantA}, ${m!.id}, ${f.entityA})`;
    });
    const ids = (await asUser(lectureA, f.tenantA, (tx) => tx`SELECT id FROM opportunities`)).map((r) => r.id);
    expect(ids).toContain(opp);
    expect(ids).not.toContain(other);
  });
});

describe("workflow Go/No-Go", () => {
  it("transition interdite refusée", async () => {
    await expect(stage(cdpA, opp, "gagne")).rejects.toThrow(/Transition interdite/);
  });

  it("motif obligatoire à la sortie de Go/No-Go, décision enregistrée et historisée", async () => {
    await stage(cdpA, opp, "qualifie");
    await stage(cdpA, opp, "go_nogo");
    await expect(stage(cdpA, opp, "consultation")).rejects.toThrow(/Motif obligatoire/);
    await stage(cdpA, opp, "consultation", "Budget confirmé, référence similaire");
    const [o] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT go_decision FROM opportunities WHERE id = ${opp}`);
    expect(o!.go_decision).toBe("go");
    const h = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT to_stage, reason FROM opportunity_stage_history WHERE opportunity_id = ${opp} ORDER BY id`);
    expect(h.map((r) => r.to_stage)).toEqual(["detecte", "qualifie", "go_nogo", "consultation"]);
    expect(h.at(-1)!.reason).toBe("Budget confirmé, référence similaire");
  });

  it("No-Go = abandon motivé", async () => {
    const o2 = await newOpp(cdpA);
    await stage(cdpA, o2, "qualifie");
    await stage(cdpA, o2, "go_nogo");
    await stage(cdpA, o2, "abandonne", "Hors périmètre technique");
    const [o] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT go_decision, outcome_reason FROM opportunities WHERE id = ${o2}`);
    expect(o).toEqual({ go_decision: "no_go", outcome_reason: "Hors périmètre technique" });
  });

  it("go_decision n'est pas modifiable directement", async () => {
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`UPDATE opportunities SET go_decision = 'no_go' WHERE id = ${opp}`)).rejects.toThrow(/go_decision/);
  });
});

describe("appel d'offres, consultations, devis", () => {
  let rfq: string; let req1: string; let quote: string; let line1: string;

  it("appel d'offres dédoublonné par URL source", async () => {
    await asUser(cdpA, f.tenantA, (tx) => tx`INSERT INTO tenders (tenant_id, opportunity_id, object, source_url) VALUES (${f.tenantA}, ${opp}, 'Fourniture', 'https://ao.exemple.test/123')`);
    const o3 = await newOpp(cdpA);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`INSERT INTO tenders (tenant_id, opportunity_id, object, source_url) VALUES (${f.tenantA}, ${o3}, 'Doublon', 'HTTPS://AO.EXEMPLE.TEST/123')`))
      .rejects.toThrow(/duplicate key/);
  });

  it("les lignes filles ne peuvent pas mélanger deux opportunités", async () => {
    rfq = randomUUID();
    await asUser(cdpA, f.tenantA, (tx) => tx`INSERT INTO rfqs (id, tenant_id, opportunity_id, title, lot) VALUES (${rfq}, ${f.tenantA}, ${opp}, 'Lot 1 imagerie', 'Lot 1')`);
    const o4 = await newOpp(cdpA);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`
      INSERT INTO requirements (tenant_id, opportunity_id, rfq_id, line_no, designation) VALUES (${f.tenantA}, ${o4}, ${rfq}, 1, 'x')`)).rejects.toThrow(/foreign key/);
  });

  it("rapprochement : une ligne de devis n'a qu'un besoin actif ; validation horodatée", async () => {
    const org = randomUUID();
    req1 = randomUUID(); quote = randomUUID(); line1 = randomUUID();
    await asUser(cdpA, f.tenantA, async (tx) => {
      await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${org}, ${f.tenantA}, 'Fournisseur test', '{fournisseur}')`;
      await tx`INSERT INTO requirements (id, tenant_id, opportunity_id, rfq_id, line_no, reference, designation, quantity) VALUES (${req1}, ${f.tenantA}, ${opp}, ${rfq}, 1, 'ECG-12', 'Électrocardiographe 12 pistes', 2)`;
      await tx`INSERT INTO supplier_quotes (id, tenant_id, opportunity_id, rfq_id, supplier_org_id, currency, fx_rate) VALUES (${quote}, ${f.tenantA}, ${opp}, ${rfq}, ${org}, 'USD', 0.92)`;
      await tx`INSERT INTO quote_lines (id, tenant_id, opportunity_id, quote_id, line_no, reference, designation, quantity, unit_price, source_row, confidence)
               VALUES (${line1}, ${f.tenantA}, ${opp}, ${quote}, 1, 'ECG-12', 'ECG 12 dérivations', 2, 1500, 5, 0.9)`;
      await tx`INSERT INTO comparison_matches (tenant_id, opportunity_id, requirement_id, quote_line_id, method, confidence) VALUES (${f.tenantA}, ${opp}, ${req1}, ${line1}, 'reference', 1)`;
    });
    const req2 = randomUUID();
    await asUser(cdpA, f.tenantA, (tx) => tx`INSERT INTO requirements (id, tenant_id, opportunity_id, rfq_id, line_no, designation) VALUES (${req2}, ${f.tenantA}, ${opp}, ${rfq}, 2, 'Chariot')`);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`
      INSERT INTO comparison_matches (tenant_id, opportunity_id, requirement_id, quote_line_id, method) VALUES (${f.tenantA}, ${opp}, ${req2}, ${line1}, 'manuel')`)).rejects.toThrow(/duplicate key/);
    await asUser(cdpA, f.tenantA, (tx) => tx`UPDATE comparison_matches SET status = 'valide' WHERE quote_line_id = ${line1}`);
    const [m] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT validated_by, validated_at FROM comparison_matches WHERE quote_line_id = ${line1}`);
    expect(m!.validated_by).toBe(cdpA);
    expect(m!.validated_at).toBeTruthy();
  });

  it("offre : totaux calculés à la validation (direction), version figée ensuite", async () => {
    const v = randomUUID();
    await asUser(cdpA, f.tenantA, async (tx) => {
      await tx`INSERT INTO proposal_versions (id, tenant_id, opportunity_id, version_no, title, currency) VALUES (${v}, ${f.tenantA}, ${opp}, 1, 'Offre', 'EUR')`;
      await tx`INSERT INTO proposal_lines (tenant_id, opportunity_id, version_id, line_no, category, label, quantity, unit_cost, cost_currency, fx_rate, margin_pct, quote_line_id)
               VALUES (${f.tenantA}, ${opp}, ${v}, 1, 'achat', 'ECG', 2, 1500, 'USD', 0.92, 25, ${line1}),
                      (${f.tenantA}, ${opp}, ${v}, 2, 'fret', 'Transport', 1, 333.33, 'EUR', 1, 10, NULL)`;
    });
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`UPDATE proposal_versions SET status = 'validee' WHERE id = ${v}`)).rejects.toThrow(/direction/);
    await asUser(dirA, f.tenantA, (tx) => tx`UPDATE proposal_versions SET status = 'validee' WHERE id = ${v}`);
    const [pv] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT total_cost, total_sale, validated_by FROM proposal_versions WHERE id = ${v}`);
    // 2×1500×0.92 = 2760 ; +333.33 = 3093.33 ; vente 2760×1.25 + 333.33×1.10 = 3450 + 366.663 = 3816.66
    expect(pv).toEqual({ total_cost: "3093.33", total_sale: "3816.66", validated_by: dirA });
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`UPDATE proposal_lines SET unit_cost = 1 WHERE version_id = ${v}`)).rejects.toThrow(/immuable/);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`UPDATE proposal_versions SET title = 'modifiée' WHERE id = ${v}`)).rejects.toThrow(/immuable/);
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`DELETE FROM proposal_versions WHERE id = ${v}`)).rejects.toThrow(/immuable/);
    await asUser(cdpA, f.tenantA, (tx) => tx`UPDATE proposal_versions SET status = 'envoyee' WHERE id = ${v}`);
    const [sent] = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT sent_on FROM proposal_versions WHERE id = ${v}`);
    expect(sent!.sent_on).toBeTruthy();
    // La ligne de devis référencée par une offre figée ne peut plus être supprimée (traçabilité)
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`DELETE FROM quote_lines WHERE id = ${line1}`)).rejects.toThrow(/immuable/);
  });
});

describe("conversion en projet", () => {
  it("refusée tant que l'opportunité n'est pas gagnée", async () => {
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`SELECT app.convert_opportunity(${opp})`)).rejects.toThrow(/gagnée/);
  });

  it("une seule fois, même en parallèle ; client, offre et historique conservés", async () => {
    await stage(cdpA, opp, "chiffrage");
    await stage(cdpA, opp, "offre_envoyee");
    await stage(cdpA, opp, "gagne", "Attribution notifiée");
    const results = await Promise.all([1, 2, 3].map(() =>
      asUser(cdpA, f.tenantA, async (tx) => (await tx`SELECT app.convert_opportunity(${opp}, ${["technique"]}) AS p`)[0]!.p as string)));
    expect(new Set(results).size).toBe(1);
    const pid = results[0]!;
    const projects = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT id, contract_ref, currency, hidden_tabs, project_type FROM projects WHERE title = 'Opportunité test'`);
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ id: pid, currency: "EUR", hidden_tabs: ["technique"], project_type: "installation" });
    expect(projects[0]!.contract_ref).toMatch(/^OPP-\d{4}-\d{3} v1$/);
    const acts = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT kind, body FROM activities WHERE project_id = ${pid}`);
    expect(acts).toHaveLength(1);
    expect(acts[0]!.body).toContain("Attribution notifiée");
    expect(acts[0]!.body).toContain("3816.66 EUR");
    // le créateur devient responsable du projet
    const mem = await asUser(cdpA, f.tenantA, (tx) => tx`SELECT project_role FROM project_members WHERE project_id = ${pid} AND user_id = ${cdpA}`);
    expect(mem[0]!.project_role).toBe("responsable");
  });

  it("le lien de conversion est immuable et le lecteur ne peut pas convertir", async () => {
    await expect(asUser(cdpA, f.tenantA, (tx) => tx`UPDATE opportunities SET converted_project_id = NULL, converted_at = NULL WHERE id = ${opp}`)).rejects.toThrow(/convertie/);
    await expect(asUser(lectureA, f.tenantA, (tx) => tx`SELECT app.convert_opportunity(${opp})`)).rejects.toThrow(/non autorisé/);
  });
});
