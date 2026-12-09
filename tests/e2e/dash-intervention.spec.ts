import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Fiche intervention : tableau de bord", () => {
  test("avancement du dossier, contrôles, réserves, temps ; « Pour clôturer » mène aux sections", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/biomedical?view=interventions");
    await page.locator("main table a[href^='/biomedical/interventions/']").first().click();
    await expect(page).toHaveURL(/\/biomedical\/interventions\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    for (const label of ["Avancement du dossier", "Contrôles", "Réserves ouvertes", "Temps passé"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    for (const h of ["Pour clôturer", "Résultat par équipement"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: /étape\(s\) sur \d+/ })).toBeVisible();
    for (const anchor of ["decisions", "equipements", "reserves", "signatures", "pv"]) await expect(page.locator(`#${anchor}`)).toHaveCount(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
