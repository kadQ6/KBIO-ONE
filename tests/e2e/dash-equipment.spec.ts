import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Fiche équipement : tableau de bord", () => {
  test("tuiles état / préventif / interventions / arrêt, à faire maintenant, types, puis la fiche détaillée", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/biomedical?view=parc");
    await page.getByRole("link", { name: /^EQ-\d{6}$/ }).first().click();
    await expect(page).toHaveURL(/\/biomedical\/equipment\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    for (const label of ["État", "Prochain préventif", "Interventions (12 mois)", "Arrêt (12 mois)"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    for (const h of ["À faire maintenant", "Interventions par type (12 mois)"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    expect(await page.locator("#equipement-focus ol > li").count()).toBeLessThanOrEqual(5);
    await expect(page.getByRole("img", { name: "Interventions par mois sur 12 mois" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
