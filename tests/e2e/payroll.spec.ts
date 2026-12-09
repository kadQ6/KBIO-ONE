import { expect, test, type Page } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const ENTITY = "DEMO-FR — [FICTIF] Démo Ingénierie France";
const iso = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function submit(page: Page) {
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

test.describe("paie (retour utilisateur 2026-12-06)", () => {
  test("bulletins saisis comme facture fournisseur → requalifiés en paie ; plus de fournisseur ni d'organisation « Paie »", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const org = `[FICTIF] Paie ${id} (salaires et charges sociales)`;
    await login(page, "admin@exemple.test");
    await createOrg(page, org, "Fournisseur");
    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: "Nouveau projet" }).click();
    await page.fill("#f-project-title", `[FICTIF] Projet paie ${id}`);
    await page.selectOption("#f-project-legal_entity_id", { label: ENTITY });
    await page.selectOption("#f-project-project_type", "vente");
    await submit(page);
    await page.getByRole("link", { name: new RegExp(`Projet paie ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Projet paie ${id}` })).toBeVisible();
    await page.goto(`${page.url().split("?")[0]}?tab=finances`);

    // Saisie erronée (comme en production) : facture fournisseur validée, payée en partie
    await page.getByRole("button", { name: "Nouvelle facture fournisseur" }).click();
    await page.selectOption("dialog[open] #f-invoice-org_id", { label: org });
    await page.fill("dialog[open] #f-invoice-number", `BULLETINS-${id}`);
    await page.fill("dialog[open] #f-invoice-issue_date", iso(-3));
    await page.fill("dialog[open] #f-invoice-amount_ht", "1685.23");
    await submit(page);
    const row = page.getByRole("row").filter({ hasText: `BULLETINS-${id}` });
    await row.getByRole("button", { name: "Valider", exact: true }).click();
    await expect(row.getByText("Validée")).toBeVisible();
    await row.getByRole("button", { name: "Enregistrer un paiement" }).click();
    await page.locator("dialog[open] input[inputmode=decimal]").fill("982.95");
    await submit(page);

    // Finances › Fournisseurs : requalification (confirmation)
    await page.goto("/finance?view=fournisseurs");
    const sup = page.getByRole("row").filter({ hasText: `BULLETINS-${id}` });
    page.once("dialog", (dlg) => dlg.accept());
    await sup.getByRole("button", { name: "Requalifier en paie" }).click();
    await expect(sup).toHaveCount(0);

    // Trésorerie › Paie : versement repris avec son paiement ; reste à payer réglé
    await page.goto("/finance?view=paie&mode=versements");
    const run = page.getByRole("row").filter({ hasText: `BULLETINS-${id}` });
    await expect(run).toContainText(/1[\s ]685,23/);
    await expect(run).toContainText(/982,95/);
    await expect(run).toContainText(/702,28/);
    await run.getByRole("button", { name: "Enregistrer un paiement" }).click();
    await expect(page.locator("dialog[open] #f-payrollPayment-amount")).toHaveValue("702.28");
    await submit(page);
    await expect(run.getByRole("button", { name: "Enregistrer un paiement" })).toHaveCount(0);

    // L'organisation « Paie » n'est plus dans l'annuaire ; le technicien n'a pas accès à la paie
    await page.goto(`/resources?tab=organizations&q=${encodeURIComponent(`Paie ${id}`)}`);
    await expect(page.getByRole("button", { name: org })).toHaveCount(0);
    await login(page, "tech@exemple.test");
    await page.goto("/finance?view=paie");
    await expect(page.getByText(`BULLETINS-${id}`)).toHaveCount(0);
  });
});
