import { expect, test, type Page } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const ENTITY = "DEMO-FR — [FICTIF] Démo Ingénierie France";
const iso = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function submit(page: Page) {
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

/** Valeur d'un indicateur financier (libellé exact). */
const kpi = (page: Page, label: string) => page.locator("dl > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) }).locator("dd");

async function clickAndSettle(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).first().click();
  await page.waitForLoadState("networkidle");
}

test.describe("recette 3 — achats et finances (lot 3)", () => {
  test("commande USD → approbation → réception partielle → facture → paiement partiel → indicateurs sans double comptage → banque", async ({ page }) => {
    test.setTimeout(180_000);
    const id = uniq();
    const client = `[FICTIF] Hôpital ${id}`, sup = `[FICTIF] Fournisseur ${id}`;

    // Chef de projet : référentiels, projet EUR, demande d'achat en USD
    await login(page, "cdp@exemple.test");
    await createOrg(page, client, "Hôpital");
    await createOrg(page, sup, "Fournisseur");

    // Taux USD→EUR daté (même valeur 0,9 pour tous les tests : un doublon de date est sans effet)
    await page.goto("/purchases?view=fx");
    await page.getByRole("button", { name: "Nouveau taux" }).click();
    await page.fill("dialog[open] #f-fxRate-base_currency", "USD");
    await page.fill("dialog[open] #f-fxRate-quote_currency", "EUR");
    await page.fill("dialog[open] #f-fxRate-rate", "0.9");
    await page.fill("dialog[open] #f-fxRate-rate_date", `2025-0${1 + Math.floor(Math.random() * 9)}-${String(1 + Math.floor(Math.random() * 28)).padStart(2, "0")}`);
    await page.fill("dialog[open] #f-fxRate-source", "[FICTIF] saisie test");
    await page.locator("dialog[open] button[type=submit]").click();
    await page.waitForLoadState("networkidle");
    if (await page.locator("dialog[open]").count()) await page.keyboard.press("Escape");

    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: "Nouveau projet" }).click();
    await page.fill("#f-project-title", `[FICTIF] Projet finance ${id}`);
    await page.selectOption("#f-project-legal_entity_id", { label: ENTITY });
    await page.selectOption("#f-project-project_type", "installation");
    await page.selectOption("#f-project-client_org_id", { label: client });
    await submit(page);
    await page.getByRole("link", { name: new RegExp(`Projet finance ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Projet finance ${id}` })).toBeVisible();
    const projectUrl = page.url().split("?")[0]!;

    await page.getByRole("main").getByRole("link", { name: "Achats", exact: true }).click();
    await page.getByRole("button", { name: "Nouvelle demande d'achat" }).click();
    await page.selectOption("dialog[open] #f-purchaseOrder-supplier_org_id", { label: sup });
    await page.fill("dialog[open] #f-purchaseOrder-reference", `PO-${id}`);
    await page.fill("dialog[open] #f-purchaseOrder-currency", "USD");
    await page.fill("dialog[open] #f-purchaseOrder-ordered_on", iso());
    await submit(page);
    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await page.fill("dialog[open] #f-poLine-designation", "Moniteur multiparamétrique");
    await page.fill("dialog[open] #f-poLine-quantity", "10");
    await page.fill("dialog[open] #f-poLine-unit_price", "100");
    await submit(page);
    await expect(page.getByText(/Total HT : 1[\s ]000,00[\s ]\$US/)).toBeVisible();
    // Le chef de projet ne peut pas approuver
    await expect(page.getByRole("button", { name: "Approuver", exact: true })).toHaveCount(0);
    const achatsUrl = page.url();

    // Direction : approbation (seule habilitée, décision V1) ; la finance ne peut pas approuver
    await login(page, "finance@exemple.test");
    await page.goto(achatsUrl);
    await expect(page.getByRole("button", { name: "Approuver", exact: true })).toHaveCount(0);
    await login(page, "direction@exemple.test");
    await page.goto(achatsUrl);
    await clickAndSettle(page, "Approuver");
    // Finance : envoi, réception partielle
    await login(page, "finance@exemple.test");
    await page.goto(achatsUrl);
    await clickAndSettle(page, "Marquer envoyée");
    await page.getByRole("button", { name: "Réceptionner" }).click();
    await page.fill("dialog[open] #f-receipt-quantity", "6");
    await submit(page);
    await expect(page.getByText("Reçue partiellement").first()).toBeVisible();

    // Contrat, budget validé
    await page.goto(`${projectUrl}?tab=finances`);
    await page.getByRole("button", { name: "Nouveau contrat / avenant" }).click();
    await page.fill("dialog[open] #f-contract-reference", `CT-${id}`);
    await page.fill("dialog[open] #f-contract-amount_ht", "5000");
    await page.fill("dialog[open] #f-contract-signed_on", iso(-20));
    await submit(page);
    await clickAndSettle(page, "Budget vide");
    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await page.fill("dialog[open] #f-budgetLine-amount", "2000");
    await page.fill("dialog[open] #f-budgetLine-label", "Équipements");
    await submit(page);
    await page.getByRole("button", { name: "Valider la révision" }).click();
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("button", { name: "Ajouter une ligne" })).toHaveCount(0);

    // Facture client échue (EUR)
    await page.getByRole("button", { name: "Nouvelle facture client" }).click();
    await page.selectOption("dialog[open] #f-invoice-org_id", { label: client });
    await page.fill("dialog[open] #f-invoice-number", `FC-${id}`);
    await page.fill("dialog[open] #f-invoice-issue_date", iso(-10));
    await page.fill("dialog[open] #f-invoice-due_date", iso(-1));
    await page.fill("dialog[open] #f-invoice-amount_ht", "3000");
    await page.fill("dialog[open] #f-invoice-tax_amount", "600");
    await submit(page);

    // Facture fournisseur sur la commande (USD, facture = reçu)
    await page.getByRole("button", { name: "Nouvelle facture fournisseur" }).click();
    await page.selectOption("dialog[open] #f-invoice-org_id", { label: sup });
    await page.selectOption("dialog[open] #f-invoice-po_id", { label: `PO-${id} — ${sup} (USD)` });
    await page.fill("dialog[open] #f-invoice-number", `FF-${id}`);
    await page.fill("dialog[open] #f-invoice-currency", "USD");
    await page.fill("dialog[open] #f-invoice-issue_date", iso());
    await page.fill("dialog[open] #f-invoice-amount_ht", "600");
    await submit(page);
    // Factures détaillées : la facture client est ventilée en lignes (l'en-tête est recalculé : 3 000 + 600 TVA),
    // la facture fournisseur reprend les quantités reçues de la commande (6 × 100 USD = 600)
    await page.getByRole("row").filter({ hasText: `FC-${id}` }).getByRole("link", { name: /Détail/ }).click();
    await expect(page.getByText(/Facture saisie en en-tête/)).toBeVisible();
    for (const [desc, q, pu] of [["Prestation installation", "2", "1250"], ["Formation", "1", "500"]] as const) {
      await page.getByRole("button", { name: "Ajouter une ligne" }).click();
      await page.fill("dialog[open] #f-invoiceLine-description", desc);
      await page.fill("dialog[open] #f-invoiceLine-quantity", q);
      await page.fill("dialog[open] #f-invoiceLine-unit_price", pu);
      await page.fill("dialog[open] #f-invoiceLine-tax_pct", "20");
      await submit(page);
    }
    await expect(page.getByRole("row").filter({ hasText: "Prestation installation" })).toContainText(/2[\s ]500,00/);
    await expect(page.locator("dd", { hasText: /^3[\s ]600,00/ })).toBeVisible();
    await page.goto(`${projectUrl}?tab=finances`);
    await expect(page.getByRole("row").filter({ hasText: `FC-${id}` }).getByRole("link", { name: "Détail (2)" })).toBeVisible();
    await page.getByRole("row").filter({ hasText: `FF-${id}` }).getByRole("link", { name: /Détail/ }).click();
    await clickAndSettle(page, "Reprendre les lignes reçues de la commande");
    await expect(page.getByRole("row").filter({ hasText: "Moniteur multiparamétrique" })).toContainText(/600,00/);
    await expect(page.getByText(/Commande, ligne 1/).first()).toBeVisible();
    await page.goto(`${projectUrl}?tab=finances`);

    for (const num of [`FC-${id}`, `FF-${id}`]) {
      const row = page.getByRole("row").filter({ hasText: num });
      await row.getByRole("button", { name: "Valider", exact: true }).click();
      await expect(row.getByText("Validée")).toBeVisible();
    }

    // Numérotation légale : la facture client reçoit son numéro à la validation, la saisie reste en référence provisoire
    const legal = (await page.getByRole("row").filter({ hasText: `FC-${id}` }).textContent())!.match(/FA-DEMO-FR-\d{4}-\d{5}/)![0];
    await expect(page.getByRole("row").filter({ hasText: `FC-${id}` })).toContainText(`réf. provisoire FC-${id}`);

    // Paiement partiel fournisseur 400 USD
    await page.getByRole("button", { name: "Enregistrer un paiement" }).last().click();
    await page.locator("dialog[open] input[inputmode=decimal]").fill("400");
    await page.locator("dialog[open] label", { hasText: "Référence" }).locator("input").fill(`PAY-${id}`);
    await submit(page);

    // Paiement client saisi à une mauvaise date : corrigé depuis la facture, puis supprimé (la créance redevient entière)
    const fc = page.getByRole("row").filter({ hasText: `FC-${id}` });
    await fc.getByRole("button", { name: "Enregistrer un paiement" }).click();
    await page.locator("dialog[open] input[inputmode=decimal]").fill("1000");
    await page.locator("dialog[open] input[type=date]").fill(iso(-5));
    await submit(page);
    const fmtDay = (n: number) => new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(new Date(iso(n)));
    await fc.getByRole("button", { name: new RegExp(`Payé le ${fmtDay(-5)}`) }).click();
    await page.fill("dialog[open] #f-payment-paid_on", iso(-3));
    await submit(page);
    await expect(fc.getByRole("button", { name: new RegExp(`Payé le ${fmtDay(-3)}`) })).toBeVisible();
    page.once("dialog", (dlg) => dlg.accept());
    await fc.getByRole("button", { name: "Supprimer" }).click();
    await expect(fc.getByRole("button", { name: /Payé le/ })).toHaveCount(0);

    // Indicateurs (EUR, taux 0,9) : engagé = max(commandé 1000, facturé 600) USD ; encouru = max(reçu 600, facturé 600)
    await expect(kpi(page, "Contractualisé HT")).toHaveText(/5[\s ]000,00/);
    await expect(kpi(page, "Budget \\(coût\\)")).toHaveText(/2[\s ]000,00/);
    await expect(kpi(page, "Engagé")).toHaveText(/^900,00/);
    await expect(kpi(page, "Coût encouru")).toHaveText(/^540,00/);
    await expect(kpi(page, "Décaissé")).toHaveText(/^360,00/);
    await expect(kpi(page, "Reste à payer")).toHaveText(/^180,00/);
    await expect(kpi(page, "Créances échues")).toHaveText(/3[\s ]600,00/);
    await expect(kpi(page, "Trésorerie nette projet")).toHaveText(/^-360,00/);
    await expect(kpi(page, "Coût final estimé")).toHaveText(/2[\s ]000,00/);
    await expect(kpi(page, "Marge finale estimée")).toHaveText(/3[\s ]000,00/);

    // Créance visible dans Finances, brouillon de relance (aucun envoi)
    await page.goto("/finance?view=creances");
    await expect(page.getByRole("link", { name: new RegExp(legal) })).toBeVisible();
    await expect(page.locator("textarea[aria-label='Brouillon de relance']", { hasText: legal })).toHaveCount(1);

    // Banque : compte USD, import d'un relevé, rapprochement avec le paiement
    await page.goto("/finance?view=banque");
    await page.getByRole("button", { name: "Nouveau compte" }).click();
    await page.selectOption("dialog[open] #f-bankAccount-legal_entity_id", { label: ENTITY });
    await page.fill("dialog[open] #f-bankAccount-currency", "USD");
    await page.fill("dialog[open] #f-bankAccount-name", `[FICTIF] Compte USD ${id}`);
    await page.fill("dialog[open] #f-bankAccount-opening_date", iso(-30));
    await submit(page);
    await page.getByRole("link", { name: new RegExp(`Compte USD ${id}`) }).click();
    const csv = `Date;Libellé;Montant\n${iso()};VIR PAY-${id} ${sup};-400,00\n${iso()};FRAIS BANCAIRES ${id};-12,50\n`;
    await page.locator("input[type=file][name=file]").setInputFiles({ name: `releve-${id}.csv`, mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
    await page.locator("form button[type=submit]", { hasText: "Importer un relevé" }).click();
    await expect(page.getByText("2 ligne(s) importée(s), 0 doublon(s) ignoré(s), 0 ligne(s) illisible(s).")).toBeVisible();
    // Ré-import : dédoublonnage (page rechargée : le formulaire est re-rendu après le premier import)
    await page.reload();
    await page.locator("input[type=file][name=file]").setInputFiles({ name: `releve-${id}.csv`, mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
    await page.locator("form button[type=submit]", { hasText: "Importer un relevé" }).click();
    await expect(page.getByText("0 ligne(s) importée(s), 2 doublon(s) ignoré(s), 0 ligne(s) illisible(s).")).toBeVisible();
    await page.reload();
    await clickAndSettle(page, "Rapprocher");
    await expect(page.getByText(new RegExp(`✓ .*PAY-${id}`))).toBeVisible();
  });

  test("technicien : ni achats ni finances", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: /Installation bloc opératoire/ }).click();
    await expect(page.getByRole("heading", { name: "[FICTIF] Installation bloc opératoire" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Achats" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Finances" })).toHaveCount(0);
    await page.goto("/finance");
    await expect(page.getByRole("heading", { name: "Finances" })).toHaveCount(0);
  });

  test("lecture : achats en consultation, finances projet inaccessibles", async ({ page }) => {
    await login(page, "lecture@exemple.test");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: /Installation bloc opératoire/ }).click();
    await page.getByRole("main").getByRole("link", { name: "Achats", exact: true }).click();
    await expect(page.getByRole("button", { name: "Nouvelle demande d'achat" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Finances" })).toHaveCount(0);
  });
});
