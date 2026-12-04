import { expect, test, type Page } from "@playwright/test";
import { login, uniq } from "./helpers";

async function createOrg(page: Page, name: string, kind: "Fournisseur" | "Hôpital") {
  await page.goto("/resources?tab=organizations&reset=1");
  await page.getByRole("button", { name: "Nouvelle organisation" }).click();
  await page.fill("#f-organization-name", name);
  await page.getByLabel(kind, { exact: true }).check();
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.getByRole("button", { name })).toBeVisible();
}

async function importQuote(page: Page, file: { name: string; body: string }, supplier: string, currency: string) {
  await page.getByRole("button", { name: "Importer un devis (XLSX/CSV)" }).click();
  await page.locator("dialog[open] input[type=file]").setInputFiles({ name: file.name, mimeType: "text/csv", buffer: Buffer.from(file.body, "utf8") });
  await page.getByRole("button", { name: "Analyser le fichier" }).click();
  await expect(page.getByText(/Aperçu \(2 lignes détectées\)/)).toBeVisible();
  await page.locator("dialog[open] select").first().selectOption({ label: supplier });
  await page.locator("dialog[open] input[maxlength='3']").fill(currency);
  await page.getByRole("button", { name: "Importer 2 lignes" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: supplier })).toBeVisible();
}

async function stage(page: Page, to: string, go?: "go") {
  await page.getByRole("button", { name: "Changer d'étape" }).click();
  await page.locator("dialog[open] select").first().selectOption(to);
  if (go) await page.locator("dialog[open] select").nth(1).selectOption(go);
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

test.describe("recette 1 — business (lot 2)", () => {
  test("opportunité → 2 devis importés → comparatif → offre validée → projet unique", async ({ page }) => {
    const id = uniq();
    await login(page, "cdp@exemple.test");
    const client = `[FICTIF] Hôpital ${id}`, supA = `[FICTIF] Fournisseur A ${id}`, supB = `[FICTIF] Fournisseur B ${id}`;
    await createOrg(page, client, "Hôpital");
    await createOrg(page, supA, "Fournisseur");
    await createOrg(page, supB, "Fournisseur");

    // Taux USD→EUR daté (aucune addition de devises sans taux)
    await page.goto("/business?view=fx");
    await page.getByRole("button", { name: "Nouveau taux" }).click();
    await page.fill("dialog[open] #f-fxRate-base_currency", "USD");
    await page.fill("dialog[open] #f-fxRate-quote_currency", "EUR");
    await page.fill("dialog[open] #f-fxRate-rate", "0.9");
    const day = String(1 + Math.floor(Math.random() * 28)).padStart(2, "0");
    const month = String(1 + Math.floor(Math.random() * 12)).padStart(2, "0");
    await page.fill("dialog[open] #f-fxRate-rate_date", `20${20 + Math.floor(Math.random() * 5)}-${month}-${day}`);
    await page.fill("dialog[open] #f-fxRate-source", "[FICTIF] saisie test");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);

    // Opportunité
    await page.goto("/business");
    await page.getByRole("button", { name: "Nouvelle opportunité" }).click();
    await page.fill("#f-opportunity-title", `[FICTIF] Opportunité ${id}`);
    await page.selectOption("#f-opportunity-legal_entity_id", { label: "DEMO-FR — [FICTIF] Démo Ingénierie France" });
    await page.selectOption("#f-opportunity-client_org_id", { label: client });
    await page.fill("#f-opportunity-currency", "EUR");
    await page.locator("dialog[open] button[type=submit]").click();
    await page.getByRole("link", { name: new RegExp(`Opportunité ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Opportunité ${id}` })).toBeVisible();
    const oppUrl = page.url().split("?")[0]!;

    // Besoins
    await page.getByRole("link", { name: "Besoins" }).click();
    for (const [ref, des, qty] of [["MON-100", "Moniteur multiparamétrique", "4"], ["PSE-200", "Pousse-seringue électrique", "10"]]) {
      await page.getByRole("button", { name: "Nouvelle ligne de besoin" }).click();
      await page.fill("dialog[open] #f-requirement-reference", ref!);
      await page.fill("dialog[open] #f-requirement-designation", des!);
      await page.fill("dialog[open] #f-requirement-quantity", qty!);
      await page.locator("dialog[open] button[type=submit]").click();
      await expect(page.getByRole("button", { name: des! })).toBeVisible();
    }

    // Devis importés (CSV), deux devises
    await page.getByRole("link", { name: "Devis" }).click();
    await importQuote(page, { name: `devis-a-${id}.csv`, body: `Réf.;Désignation;Qté;PU HT\nMON-100;Moniteur patient;4;2 500,00\nPSE-200;Pousse seringue;10;800,00\n` }, supA, "EUR");
    await importQuote(page, { name: `devis-b-${id}.csv`, body: `Ref,Description,Qty,Unit price\nMON-100,Patient monitor,4,3000\nXX-1,Infusion pump syringe driver electric,10,700\n` }, supB, "USD");

    // Comparatif : rapprochement auto, validation des suggestions, meilleur prix
    await page.getByRole("link", { name: "Comparatif" }).click();
    await page.getByRole("button", { name: "Rapprocher automatiquement" }).click();
    await expect(page.getByText(/rapprochement\(s\) proposé\(s\)/)).toBeVisible();
    while (await page.getByRole("button", { name: "Valider", exact: true }).count()) {
      await page.getByRole("button", { name: "Valider", exact: true }).first().click();
      await page.waitForLoadState("networkidle");
    }
    await expect(page.getByText("Meilleur").first()).toBeVisible();
    const exp = page.waitForEvent("download");
    await page.getByRole("link", { name: "Exporter Excel" }).click();
    expect((await exp).suggestedFilename()).toBe("comparatif.xlsx");

    // Offre depuis les meilleurs prix, validation (immuable)
    await page.getByRole("link", { name: "Offre" }).click();
    await page.getByRole("button", { name: "Nouvelle version depuis les meilleurs prix" }).click();
    await expect(page.getByText("Prix total HT")).toBeVisible();
    await page.getByRole("button", { name: "Valider cette version" }).click();
    await expect(page.getByText(/Version validée : non modifiable/)).toBeVisible();

    // Workflow jusqu'à gagnée puis conversion
    await page.goto(oppUrl);
    await stage(page, "qualifie");
    await stage(page, "go_nogo");
    await stage(page, "consultation", "go");
    await stage(page, "chiffrage");
    await stage(page, "offre_envoyee");
    await stage(page, "gagne");
    await page.getByRole("button", { name: "Créer le projet" }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await expect(page.getByRole("heading", { name: `[FICTIF] Opportunité ${id}` })).toBeVisible();
    await expect(page.getByText("Création depuis l'opportunité gagnée")).toBeVisible();

    // Pas de doublon : plus de bouton de conversion, lien vers le projet
    await page.goto(oppUrl);
    await expect(page.getByRole("button", { name: "Créer le projet" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Projet créé DEMO-FR-\d{4}-\d{3}/ })).toBeVisible();
  });

  test("lecture : consultation seule, aucun bouton d'édition", async ({ page }) => {
    await login(page, "lecture@exemple.test");
    await page.goto("/business");
    await expect(page.getByRole("heading", { name: "Business" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Nouvelle opportunité" })).toHaveCount(0);
  });

  test("technicien : module Business inaccessible", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/business");
    await expect(page.getByRole("heading", { name: "Business" })).toHaveCount(0);
  });
});
