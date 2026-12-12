import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import { login, uniq } from "./helpers";

/**
 * Business (2026-12-11) : matrice de conformité AO, consultation multi-fournisseurs, échéancier des relances,
 * demande de prix PDF, offre client PDF / Word / Excel sans données internes. Données [FICTIF].
 */
test("AO : conformité, consultation multi-fournisseurs, relances et offre client", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  let opp = "", version = "";
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const tenant = a!.tenant_id as string;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND code = 'DEMO-FR'`;
      const [c] = await tx`INSERT INTO organizations (tenant_id, name, kinds, city) VALUES (${tenant}, ${`[FICTIF] CHU AO ${id}`}, '{client}', 'Lyon') RETURNING id`;
      const [o] = await tx`INSERT INTO opportunities (tenant_id, title, legal_entity_id, client_org_id, currency, owner_id)
        VALUES (${tenant}, ${`[FICTIF] AO moniteurs ${id}`}, ${e!.id}, ${c!.id}, 'EUR', ${a!.id}) RETURNING id`;
      opp = o!.id as string;
      await tx`INSERT INTO requirements (tenant_id, opportunity_id, lot, line_no, designation, quantity, specs) VALUES
        (${tenant}, ${opp}, '1', 1, '[FICTIF] Moniteur multiparamétrique', 4, 'ECG 12 dérivations'), (${tenant}, ${opp}, '1', 2, '[FICTIF] Pousse-seringue', 6, null)`;
      for (const n of ["Alpha", "Beta"]) await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Fournisseur ${n} ${id}`}, '{fournisseur}')`;
      const [p] = await tx`INSERT INTO proposals (tenant_id, opportunity_id, title) VALUES (${tenant}, ${opp}, 'Offre') RETURNING id`;
      const [v] = await tx`INSERT INTO proposal_versions (tenant_id, proposal_id, version_no, currency, mobilisation_cost, risk_pct, validity_days, notes, client_terms)
        VALUES (${tenant}, ${p!.id}, 1, 'EUR', 500, 0, 60, ${`NOTE-INTERNE-${id}`}, 'Paiement à 30 jours [FICTIF]') RETURNING id`;
      version = v!.id as string;
      await tx`INSERT INTO proposal_lines (tenant_id, version_id, line_no, designation, quantity, unit, unit_purchase, purchase_currency, fx_rate, margin_pct)
        VALUES (${tenant}, ${version}, 1, '[FICTIF] Moniteur multiparamétrique', 4, 'u', 1234.56, 'EUR', 1, 20)`;
    });

    await login(page, "admin@exemple.test");
    // Matrice de conformité : reprise des besoins + exigence administrative éliminatoire
    await page.goto(`/business/opportunities/${opp}?tab=conformite`);
    await page.getByRole("button", { name: "Reprendre les besoins (2)" }).click();
    await expect(page.locator("#matrice-technique tbody tr")).toHaveCount(2);
    await page.getByRole("button", { name: "Nouvelle exigence" }).click();
    await page.locator("dialog[open] #f-complianceItem-category").selectOption("administratif");
    await page.locator("dialog[open] #f-complianceItem-line_no").fill("1");
    await page.locator("dialog[open] #f-complianceItem-requirement").fill("Attestation de régularité fiscale [FICTIF]");
    await page.locator("dialog[open] input[name=eliminatory]").check();
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("#conformite-administratif")).toContainText("1 exigence éliminatoire à vérifier");
    await expect(page.locator("#conformite-global")).toContainText("Non prêt à déposer");
    for (const n of ["1", "2"]) await page.locator("#matrice-technique").getByLabel(`Statut de l'exigence ${n}`).selectOption("conforme");
    await page.locator("#matrice-administratif").getByLabel("Statut de l'exigence 1").selectOption("conforme");
    await expect(page.locator("#conformite-global")).toContainText("Prêt à déposer");
    await expect(page.locator("#conformite-global")).toContainText("100");
    const xlsx = await page.request.get(`/business/opportunities/${opp}/export?type=compliance`);
    expect(xlsx.status()).toBe(200);
    expect((await xlsx.body()).subarray(0, 2).toString()).toBe("PK");

    // Consultation multi-fournisseurs depuis le besoin
    await page.goto(`/business/opportunities/${opp}?tab=consultation`);
    await page.getByRole("button", { name: "Consultation multi-fournisseurs" }).click();
    const panel = page.getByRole("dialog");
    await panel.getByLabel(`[FICTIF] Fournisseur Alpha ${id}`).check();
    await panel.getByLabel(`[FICTIF] Fournisseur Beta ${id}`).check();
    await panel.locator("#consult-due").fill(new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10));
    await panel.getByRole("button", { name: "Créer la consultation" }).click();
    await expect(panel).toContainText("Consultation créée");
    await page.keyboard.press("Escape");
    await page.reload();
    const rows = page.locator("table tbody tr", { hasText: "[FICTIF] Fournisseur" });
    await expect(rows).toHaveCount(2);
    await rows.filter({ hasText: "Alpha" }).getByRole("button", { name: "Marquer envoyée" }).click();
    await expect(rows.filter({ hasText: "Alpha" }).locator("[data-follow]")).toHaveAttribute("data-follow", "en_attente");
    const [rfq] = await sql`SELECT id FROM rfqs WHERE opportunity_id = ${opp}`;
    const pdf = await page.request.get(`/business/opportunities/${opp}/export?type=rfq&r=${rfq!.id}`);
    expect(pdf.status()).toBe(200);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");

    // Échéancier : envoi ancien → à relancer ; Beta non envoyée
    await sql`UPDATE rfq_suppliers SET sent_on = current_date - 6 WHERE rfq_id = ${rfq!.id} AND status = 'envoyee'`;
    await page.goto(`/business?view=relances&q=${encodeURIComponent(`AO moniteurs ${id}`)}`);
    const alpha = page.locator("tbody tr", { hasText: `Fournisseur Alpha ${id}` });
    await expect(alpha.locator("[data-follow]")).toHaveAttribute("data-follow", "a_relancer");
    await expect(page.locator("tbody tr", { hasText: `Fournisseur Beta ${id}` }).locator("[data-follow]")).toHaveAttribute("data-follow", "non_envoyee");
    await alpha.getByRole("button", { name: "Relancer" }).click();
    await expect(alpha.locator("[data-follow]")).toHaveAttribute("data-follow", "en_attente");

    // Offre client : prix de vente, conditions client ; jamais le prix d'achat ni la note interne
    const offer = (f: string) => page.request.get(`/business/opportunities/${opp}/export?type=client_offer&format=${f}&v=${version}`);
    const p = await offer("pdf");
    expect(p.status()).toBe(200);
    expect(p.headers()["content-type"]).toBe("application/pdf");
    const docx = await offer("docx");
    expect(docx.status()).toBe(200);
    const xml = await (await JSZip.loadAsync(await docx.body())).file("word/document.xml")!.async("string");
    expect(xml).toContain("Offre commerciale".toUpperCase());
    expect(xml).toMatch(/1\s543,20 EUR/); // 1 234,56 / (1 − 20 %)
    expect(xml).toMatch(/Total HT : <\/w:t><\/w:r><w:r><w:rPr><w:b\/><w:color w:val="1A2B3E"\/><\/w:rPr><w:t xml:space="preserve">6\s672,80 EUR/); // 4 × 1 543,20 + 500 de prestations
    expect(xml).toContain("Paiement à 30 jours");
    expect(xml).toContain("PROJET");
    expect(xml).not.toContain("1234");
    expect(xml).not.toContain(`NOTE-INTERNE-${id}`);
    expect((await offer("xlsx")).status()).toBe(200);
    expect((await page.request.get(`/business/opportunities/${opp}/export?type=client_offer&format=exe&v=${version}`)).status()).toBe(400);
  } finally {
    if (opp) await sql`UPDATE opportunities SET archived_at = now() WHERE id = ${opp}`;
    await sql.end();
  }
});

/** Conversion sans ressaisie : devis fournisseur validé → bon de commande sur le projet issu de l'opportunité. */
test("devis validé → bon de commande, une seule fois, lignes reprises nettes de remise", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  let opp = "", project = "", quote = "";
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const tenant = a!.tenant_id as string;
      await tx`SELECT set_config('app.user_id', ${a!.id as string}, true), set_config('app.tenant_id', ${tenant}, true)`;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND code = 'DEMO-FR'`;
      const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency)
        VALUES (${tenant}, ${`BCD-${id}`}, ${`[FICTIF] Projet commande ${id}`}, ${e!.id}, 'vente', 'EUR') RETURNING id`;
      project = p!.id as string;
      const [o] = await tx`INSERT INTO opportunities (tenant_id, title, legal_entity_id, currency, owner_id, project_id)
        VALUES (${tenant}, ${`[FICTIF] AO commande ${id}`}, ${e!.id}, 'EUR', ${a!.id}, ${project}) RETURNING id`;
      opp = o!.id as string;
      const [s] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Fournisseur Gamma ${id}`}, '{fournisseur}') RETURNING id`;
      const [q] = await tx`INSERT INTO supplier_quotes (tenant_id, opportunity_id, supplier_org_id, quote_ref, currency, status)
        VALUES (${tenant}, ${opp}, ${s!.id}, ${`DV-${id}`}, 'EUR', 'valide') RETURNING id`;
      quote = q!.id as string;
      await tx`INSERT INTO quote_lines (tenant_id, quote_id, line_no, reference, designation, quantity, unit, unit_price, discount_pct, tax_pct, is_option) VALUES
        (${tenant}, ${quote}, 1, 'MON-1', '[FICTIF] Moniteur', 4, 'u', 1000, 10, 20, false),
        (${tenant}, ${quote}, 2, null, '[FICTIF] Extension de garantie', 1, 'u', 300, 0, 20, true)`;
    });

    await login(page, "admin@exemple.test");
    await page.goto(`/business/opportunities/${opp}?tab=devis`);
    await page.getByRole("button", { name: `Créer le bon de commande depuis le devis [FICTIF] Fournisseur Gamma ${id}` }).click();
    await page.getByRole("link", { name: `Bon de commande BC-DV-${id}` }).click();
    await expect(page).toHaveURL(/\/purchases\/orders\//);
    await expect(page.getByText(`BC-DV-${id}`).first()).toBeVisible();
    const lines = await sql`SELECT l.designation, l.quantity::text AS q, l.unit_price::text AS pu, l.tax_pct::text AS tva, po.status, po.project_id
      FROM po_lines l JOIN purchase_orders po ON po.id = l.po_id WHERE po.source_quote_id = ${quote}`;
    expect(lines).toHaveLength(1); // option exclue
    expect(lines[0]).toMatchObject({ designation: "[FICTIF] Moniteur", q: "4.0000", pu: "900.0000", tva: "20.0000", status: "demande", project_id: project });
    // Pas de doublon : le devis pointe désormais vers la commande existante
    await page.goto(`/business/opportunities/${opp}?tab=devis`);
    await expect(page.getByRole("link", { name: `Bon de commande BC-DV-${id}` })).toBeVisible();
    await expect(page.getByRole("button", { name: /Créer le bon de commande/ })).toHaveCount(0);
  } finally {
    if (opp) await sql`UPDATE opportunities SET archived_at = now() WHERE id = ${opp}`;
    if (project) await sql`UPDATE projects SET archived_at = now() WHERE id = ${project}`;
    await sql.end();
  }
});

/** Comparatif technique ↔ matrice de conformité : offre retenue affichée, reprise en un clic, incohérence signalée. */
test("matrice : reprise depuis le comparatif et incohérence signalée", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  let opp = "";
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const tenant = a!.tenant_id as string;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND code = 'DEMO-FR'`;
      const [o] = await tx`INSERT INTO opportunities (tenant_id, title, legal_entity_id, currency, owner_id)
        VALUES (${tenant}, ${`[FICTIF] AO comparatif ${id}`}, ${e!.id}, 'EUR', ${a!.id}) RETURNING id`;
      opp = o!.id as string;
      const [r] = await tx`INSERT INTO requirements (tenant_id, opportunity_id, lot, line_no, designation, quantity) VALUES (${tenant}, ${opp}, '1', 1, '[FICTIF] Échographe', 1) RETURNING id`;
      for (const [n, price, conf] of [["Alpha", 1000, "partiel"], ["Beta", 1500, "conforme"]] as const) {
        const [s] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] ${n} ${id}`}, '{fournisseur}') RETURNING id`;
        const [q] = await tx`INSERT INTO supplier_quotes (tenant_id, opportunity_id, supplier_org_id, currency, status, conformity)
          VALUES (${tenant}, ${opp}, ${s!.id}, 'EUR', 'valide', ${conf}) RETURNING id`;
        const [l] = await tx`INSERT INTO quote_lines (tenant_id, quote_id, line_no, designation, quantity, unit_price, brand, model)
          VALUES (${tenant}, ${q!.id}, 1, 'Échographe portable', 1, ${price}, ${`Marque${n}`}, 'E1') RETURNING id`;
        await tx`INSERT INTO comparison_matches (tenant_id, requirement_id, quote_line_id, method, validated) VALUES (${tenant}, ${r!.id}, ${l!.id}, 'manuel', true)`;
      }
    });

    await login(page, "admin@exemple.test");
    await page.goto(`/business/opportunities/${opp}?tab=conformite`);
    await page.getByRole("button", { name: "Reprendre les besoins (1)" }).click();
    const row = page.locator("#matrice-technique tbody tr").first();
    // Audit 2026-12 : sans décision, le moins-disant n'est qu'indicatif et n'est pas repris
    await expect(row.locator("[data-comparison=moins_disant]")).toContainText(`[FICTIF] Alpha ${id}`);
    await expect(row).toContainText("2 offres validées");
    await expect(page.getByRole("button", { name: "Reprendre du comparatif (0)" })).toBeDisabled();
    // Décision explicite au comparatif : on retient Alpha
    await page.goto(`/business/opportunities/${opp}?tab=comparatif`);
    await page.getByRole("button", { name: `Retenir [FICTIF] Alpha ${id} pour le besoin 1.1` }).click();
    await expect(page.getByRole("button", { name: `Retenir [FICTIF] Alpha ${id} pour le besoin 1.1` })).toHaveAttribute("aria-pressed", "true");
    await page.goto(`/business/opportunities/${opp}?tab=conformite`);
    await expect(row.locator("[data-comparison=retenu]")).toContainText(`MarqueAlpha E1 — [FICTIF] Alpha ${id}`);
    await page.getByRole("button", { name: "Reprendre du comparatif (1)" }).click();
    await expect(row.getByLabel("Statut de l'exigence 1")).toHaveValue("partiel");
    await expect(row).toContainText(`MarqueAlpha E1 — [FICTIF] Alpha ${id}`);
    await expect(page.getByRole("button", { name: "Reprendre du comparatif (0)" })).toBeDisabled();
    // Déclarée « conforme » malgré une offre retenue partielle : incohérence signalée
    await row.getByLabel("Statut de l'exigence 1").selectOption("conforme");
    await expect(row.locator("[data-inconsistent]")).toBeVisible();
  } finally {
    if (opp) await sql`UPDATE opportunities SET archived_at = now() WHERE id = ${opp}`;
    await sql.end();
  }
});
