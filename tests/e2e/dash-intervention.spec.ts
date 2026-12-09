import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed : cdp responsable

test.describe("Fiche intervention : tableau de bord", () => {
  test("avancement du dossier, contrôles, réserves, temps ; « Pour clôturer » liste les étapes manquantes", async ({ page }) => {
    test.setTimeout(60_000);
    const id = uniq();
    await login(page, "cdp@exemple.test");
    // Intervention fictive créée par le test (base de données vierge en CI)
    await page.goto("/biomedical?view=bases");
    await page.getByRole("link", { name: new RegExp(PROJECT) }).first().click();
    await page.waitForURL(/\/biomedical\/bases\//);
    await page.goto(`${page.url().split("?")[0]}?tab=interventions`);
    await page.getByRole("button", { name: "Nouvelle intervention" }).click();
    await page.fill("dialog[open] #f-intervention-title", `[FICTIF] Tableau ${id}`);
    await page.locator("dialog[open]").getByLabel("Maintenance préventive").check();
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("link", { name: new RegExp(`Tableau ${id}`) }).click();
    await page.waitForURL(/\/biomedical\/interventions\/[0-9a-f-]{36}$/);

    for (const label of ["Avancement du dossier", "Contrôles", "Réserves ouvertes", "Temps passé"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    for (const h of ["Pour clôturer", "Résultat par équipement"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: /étape\(s\) sur \d+/ })).toBeVisible();
    // Brouillon sans équipement ni résultat : ces étapes sont listées
    const focus = page.locator("#intervention-cloture");
    await expect(focus.getByRole("link", { name: "Ajouter les équipements" })).toBeVisible();
    await expect(focus.getByRole("link", { name: "Renseigner le résultat technique" })).toBeVisible();
    for (const anchor of ["decisions", "equipements", "reserves", "signatures", "pv"]) await expect(page.locator(`#${anchor}`)).toHaveCount(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
