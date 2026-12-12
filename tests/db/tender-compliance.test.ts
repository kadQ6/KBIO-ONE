import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

vi.mock("server-only", () => ({}));

/** Matrice de conformité d'AO (migration 0041) : périmètre Business, numérotation, lien unique au besoin. */
let f: Fixture;
let opp: string, req: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
afterAll(async () => { await sql.end(); });
beforeAll(async () => {
  f = await createFixture();
  opp = randomUUID(); req = randomUUID();
  await asSystem(async (tx) => {
    await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency) VALUES (${opp}, ${f.tenantA}, '[FICTIF] AO matrice', ${f.entityA}, 'EUR')`;
    await tx`INSERT INTO requirements (id, tenant_id, opportunity_id, line_no, designation, quantity) VALUES (${req}, ${f.tenantA}, ${opp}, 1, '[FICTIF] Moniteur', 2)`;
  });
});

describe("matrice de conformité", () => {
  it("Business écrit ; technicien et autre espace n'y accèdent pas", async () => {
    await A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, eliminatory)
      VALUES (${f.tenantA}, ${opp}, 'administratif', 1, 'Attestation fiscale [FICTIF]', true)`);
    expect((await A(f.users.techA, (tx) => tx`SELECT id FROM tender_compliance WHERE opportunity_id = ${opp}`)).length).toBe(0);
    await expect(A(f.users.techA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement)
      VALUES (${f.tenantA}, ${opp}, 'technique', 1, 'x')`)).rejects.toThrow(/row-level security/);
    expect((await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM tender_compliance WHERE opportunity_id = ${opp}`)).length).toBe(0);
  });

  it("numéro unique par catégorie ; une ligne de besoin reprise une seule fois ; statut contrôlé", async () => {
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement)
      VALUES (${f.tenantA}, ${opp}, 'administratif', 1, 'doublon')`)).rejects.toThrow(/duplicate|unique/i);
    await A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, requirement_id)
      VALUES (${f.tenantA}, ${opp}, 'technique', 1, 'Moniteur', ${req})`);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, requirement_id)
      VALUES (${f.tenantA}, ${opp}, 'technique', 2, 'Moniteur bis', ${req})`)).rejects.toThrow(/duplicate|unique/i);
    await expect(A(f.users.adminA, (tx) => tx`UPDATE tender_compliance SET status = 'ok' WHERE opportunity_id = ${opp}`)).rejects.toThrow(/check/i);
  });

  it("envoi de l'offre bloqué tant qu'une exigence éliminatoire est partielle, à vérifier ou non conforme", async () => {
    const o2 = randomUUID();
    await asSystem(async (tx) => {
      await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency, stage) VALUES (${o2}, ${f.tenantA}, '[FICTIF] AO envoi', ${f.entityA}, 'EUR', 'chiffrage')`;
      await tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, eliminatory, status) VALUES
        (${f.tenantA}, ${o2}, 'administratif', 1, 'Agrément [FICTIF]', true, 'partiel'),
        (${f.tenantA}, ${o2}, 'technique', 1, 'Option [FICTIF]', false, 'partiel')`;
      const [p] = await tx`INSERT INTO proposals (tenant_id, opportunity_id, title) VALUES (${f.tenantA}, ${o2}, 'Offre') RETURNING id`;
      await tx`INSERT INTO proposal_versions (tenant_id, proposal_id, version_no, currency, status, validated_by, validated_at, total_price)
        VALUES (${f.tenantA}, ${p!.id}, 1, 'EUR', 'validee', ${f.users.adminA}, now(), 1000)`;
    });
    const send = () => A(f.users.adminA, (tx) => tx`UPDATE opportunities SET stage = 'offre_envoyee' WHERE id = ${o2}`);
    await expect(send()).rejects.toThrow(/Envoi bloqué : 1 exigence/);
    await A(f.users.adminA, (tx) => tx`UPDATE tender_compliance SET status = 'a_verifier' WHERE opportunity_id = ${o2} AND eliminatory`);
    await expect(send()).rejects.toThrow(/Envoi bloqué/);
    await A(f.users.adminA, (tx) => tx`UPDATE tender_compliance SET status = 'conforme' WHERE opportunity_id = ${o2} AND eliminatory`);
    await send(); // partiel non éliminatoire toléré
    const [o] = await A(f.users.adminA, (tx) => tx`SELECT stage::text AS stage FROM opportunities WHERE id = ${o2}`);
    expect(o!.stage).toBe("offre_envoyee");
  });
  it("audit 2026-12 : éliminatoire « sans objet » justifiée obligatoirement ; envoi refusé si non justifiée (legacy) ou matrice incomplète", async () => {
    const o3 = randomUUID(), r1 = randomUUID(), r2 = randomUUID();
    await asSystem(async (tx) => {
      await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency, stage) VALUES (${o3}, ${f.tenantA}, '[FICTIF] AO complétude', ${f.entityA}, 'EUR', 'chiffrage')`;
      await tx`INSERT INTO requirements (id, tenant_id, opportunity_id, line_no, designation, quantity) VALUES
        (${r1}, ${f.tenantA}, ${o3}, 1, '[FICTIF] Échographe', 1), (${r2}, ${f.tenantA}, ${o3}, 2, '[FICTIF] Défibrillateur', 1)`;
      const [p] = await tx`INSERT INTO proposals (tenant_id, opportunity_id, title) VALUES (${f.tenantA}, ${o3}, 'Offre') RETURNING id`;
      await tx`INSERT INTO proposal_versions (tenant_id, proposal_id, version_no, currency, status, validated_by, validated_at, total_price)
        VALUES (${f.tenantA}, ${p!.id}, 1, 'EUR', 'validee', ${f.users.adminA}, now(), 1000)`;
    });
    // Création ou modification : « sans objet » éliminatoire sans réponse refusé en base
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, eliminatory, status)
      VALUES (${f.tenantA}, ${o3}, 'administratif', 1, 'Certificat ISO [FICTIF]', true, 'sans_objet')`)).rejects.toThrow(/tender_compliance_na_justified/);
    await expect(A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, eliminatory, status, response)
      VALUES (${f.tenantA}, ${o3}, 'administratif', 1, 'Certificat ISO [FICTIF]', true, 'sans_objet', '   ')`)).rejects.toThrow(/tender_compliance_na_justified/);
    // Ligne antérieure à la contrainte (NOT VALID) : simulée en retirant puis remettant la contrainte (connexion propriétaire)
    await sql.begin(async (tx) => {
      await tx`ALTER TABLE tender_compliance DROP CONSTRAINT tender_compliance_na_justified`;
      await tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, eliminatory, status)
        VALUES (${f.tenantA}, ${o3}, 'administratif', 1, 'Certificat ISO [FICTIF]', true, 'sans_objet')`;
      await tx`ALTER TABLE tender_compliance ADD CONSTRAINT tender_compliance_na_justified
        CHECK (NOT (eliminatory AND status = 'sans_objet') OR length(btrim(coalesce(response, ''))) > 0) NOT VALID`;
      await tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, requirement_id, status)
        VALUES (${f.tenantA}, ${o3}, 'technique', 1, 'Échographe', ${r1}, 'conforme')`;
    });
    const send = () => A(f.users.adminA, (tx) => tx`UPDATE opportunities SET stage = 'offre_envoyee' WHERE id = ${o3}`);
    await expect(send()).rejects.toThrow(/« sans objet » sans justification/);
    await A(f.users.adminA, (tx) => tx`UPDATE tender_compliance SET response = 'Lot sans dispositif soumis à ISO 13485 [FICTIF]' WHERE opportunity_id = ${o3} AND eliminatory`);
    // Besoin 2 non repris dans la matrice : envoi refusé
    await expect(send()).rejects.toThrow(/matrice de conformité incomplète \(1 besoin/);
    await A(f.users.adminA, (tx) => tx`INSERT INTO tender_compliance (tenant_id, opportunity_id, category, line_no, requirement, requirement_id, status)
      VALUES (${f.tenantA}, ${o3}, 'technique', 2, 'Défibrillateur', ${r2}, 'conforme')`);
    await send();
    const [o] = await A(f.users.adminA, (tx) => tx`SELECT stage::text AS stage FROM opportunities WHERE id = ${o3}`);
    expect(o!.stage).toBe("offre_envoyee");
  });
  it("audit 2026-12 : fournisseur retenu = décision explicite sur un devis validé et rapproché ; auteur tracé", async () => {
    const o4 = randomUUID(), r = randomUUID(), qv = randomUUID(), qd = randomUUID();
    await asSystem(async (tx) => {
      await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, currency) VALUES (${o4}, ${f.tenantA}, '[FICTIF] AO retenu', ${f.entityA}, 'EUR')`;
      await tx`INSERT INTO requirements (id, tenant_id, opportunity_id, line_no, designation, quantity) VALUES (${r}, ${f.tenantA}, ${o4}, 1, '[FICTIF] Moniteur', 1)`;
      const [org] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${f.tenantA}, '[FICTIF] Fournisseur', '{fournisseur}') RETURNING id`;
      for (const [q, st] of [[qv, "valide"], [qd, "brouillon"]] as const) {
        await tx`INSERT INTO supplier_quotes (id, tenant_id, opportunity_id, supplier_org_id, currency, status) VALUES (${q}, ${f.tenantA}, ${o4}, ${org!.id}, 'EUR', ${st})`;
        const [l] = await tx`INSERT INTO quote_lines (tenant_id, quote_id, line_no, designation, quantity, unit_price) VALUES (${f.tenantA}, ${q}, 1, 'Moniteur', 1, 100) RETURNING id`;
        await tx`INSERT INTO comparison_matches (tenant_id, requirement_id, quote_line_id, method, validated) VALUES (${f.tenantA}, ${r}, ${l!.id}, 'manuel', true)`;
      }
    });
    const pick = (q: string | null) => A(f.users.adminA, (tx) => tx`UPDATE requirements SET selected_quote_id = ${q} WHERE id = ${r}`);
    await expect(pick(qd)).rejects.toThrow(/devis validé de la même opportunité/);
    await expect(A(f.users.techA, (tx) => tx`UPDATE requirements SET selected_quote_id = ${qv} WHERE id = ${r}`).then((x) => x.count)).resolves.toBe(0);
    await pick(qv);
    const [sel] = await asSystem((tx) => tx`SELECT selected_quote_id, selected_by, selected_at FROM requirements WHERE id = ${r}`);
    expect(sel).toMatchObject({ selected_quote_id: qv, selected_by: f.users.adminA });
    expect(sel!.selected_at).not.toBeNull();
    // Matrice : le brouillon moins cher n'est jamais le moins-disant ; la décision explicite est distinguée
    const { comparisonPicks, loadComparisonData } = await import("../../src/lib/queries/business");
    await asSystem((tx) => tx`UPDATE quote_lines SET unit_price = 50, designation = 'Moniteur BROUILLON' WHERE quote_id = ${qd}`);
    const picks = await A(f.users.adminA, async (tx) => comparisonPicks(await loadComparisonData(tx, o4), "EUR", "2026-12-12"));
    expect(picks.get(r)).toMatchObject({ basis: "retenu", cheapestSupplier: "[FICTIF] Fournisseur" });
    await pick(null);
    const none = await A(f.users.adminA, async (tx) => comparisonPicks(await loadComparisonData(tx, o4), "EUR", "2026-12-12"));
    expect(none.get(r)).toMatchObject({ basis: "moins_disant", designation: "Moniteur" });
    // Rapprochement retiré : la décision ne peut plus être posée
    await asSystem((tx) => tx`UPDATE comparison_matches SET validated = false WHERE requirement_id = ${r}`);
    await expect(pick(qv)).rejects.toThrow(/aucune ligne rapprochée validée/);
  });
});
