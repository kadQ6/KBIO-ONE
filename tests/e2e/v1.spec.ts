import { expect, test, type Page } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const ENTITY = "DEMO-FR — [FICTIF] Démo Ingénierie France";
const iso = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function submit(page: Page) {
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

test.describe("décisions V1 (2026-12-06)", () => {
  test("pipeline en Kanban : probabilité par défaut, changement d'étape depuis la carte", async ({ page }) => {
    const id = uniq();
    await login(page, "cdp@exemple.test");
    await page.goto("/business?view=pipeline");
    await page.getByRole("button", { name: "Nouvelle opportunité" }).click();
    await page.fill("#f-opportunity-title", `[FICTIF] Kanban ${id}`);
    await page.selectOption("#f-opportunity-legal_entity_id", { label: ENTITY });
    await page.fill("#f-opportunity-currency", "EUR");
    await submit(page);

    await page.getByRole("link", { name: "Kanban", exact: true }).click();
    await page.waitForURL(/layout=kanban/);
    const card = (stage: string) => page.getByRole("region", { name: stage, exact: true }).locator("article").filter({ hasText: `Kanban ${id}` });
    await expect(card("Détectée")).toContainText("10 %");
    await expect(page.getByText("Pipeline total")).toBeVisible();
    await expect(page.getByRole("region", { name: "Gagnée", exact: true })).toBeVisible();
    await card("Détectée").getByRole("button", { name: "Changer d'étape" }).click();
    await page.locator("dialog[open] select").first().selectOption("qualifie");
    await submit(page);
    await expect(card("Qualifiée")).toContainText("25 %");
    await expect(card("Détectée")).toHaveCount(0);
  });

  test("TVA récupérable : en retard après 1 mois, déclarée puis récupérée ; Aujourd'hui", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const sup = `[FICTIF] Fournisseur TVA ${id}`;
    await login(page, "admin@exemple.test");
    await createOrg(page, sup, "Fournisseur");
    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: "Nouveau projet" }).click();
    await page.fill("#f-project-title", `[FICTIF] Projet TVA ${id}`);
    await page.selectOption("#f-project-legal_entity_id", { label: ENTITY });
    await page.selectOption("#f-project-project_type", "vente");
    await submit(page);
    await page.getByRole("link", { name: new RegExp(`Projet TVA ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Projet TVA ${id}` })).toBeVisible();
    const projectUrl = page.url().split("?")[0]!;

    await page.goto(`${projectUrl}?tab=finances`);
    await page.getByRole("button", { name: "Nouvelle facture fournisseur" }).click();
    await page.selectOption("dialog[open] #f-invoice-org_id", { label: sup });
    await page.fill("dialog[open] #f-invoice-number", `FT-${id}`);
    await page.fill("dialog[open] #f-invoice-issue_date", iso(-40));
    await page.fill("dialog[open] #f-invoice-amount_ht", "1000");
    await page.fill("dialog[open] #f-invoice-tax_amount", "200");
    await submit(page);
    const row = page.getByRole("row").filter({ hasText: `FT-${id}` });
    await row.getByRole("button", { name: "Valider", exact: true }).click();
    await expect(row.getByText("Validée")).toBeVisible();

    await page.goto("/finance?view=tva");
    const vat = page.getByRole("row").filter({ hasText: `FT-${id}` });
    await expect(vat).toContainText("À récupérer");
    await expect(vat).toContainText(/En retard depuis/);

    await page.goto("/today?vue=tout");
    await expect(page.locator("#alertes").getByRole("link", { name: /TVA non récupérée depuis plus d'un mois/ })).toBeVisible();

    await page.goto("/finance?view=tva");
    await vat.getByRole("button", { name: "Mettre à jour" }).click();
    await page.locator("dialog[open] select").first().selectOption("declaree");
    await page.fill("dialog[open] input[type=month]", iso().slice(0, 7));
    await submit(page);
    await expect(vat).toContainText("Déclarée");

    await vat.getByRole("button", { name: "Mettre à jour" }).click();
    await page.locator("dialog[open] select").first().selectOption("recuperee");
    await page.fill("dialog[open] input[type=date]", iso());
    await submit(page);
    await expect(vat).toHaveCount(0);
    await page.getByRole("link", { name: /Afficher aussi/ }).click();
    await expect(page.getByRole("row").filter({ hasText: `FT-${id}` })).toContainText("Récupérée");
  });
});
