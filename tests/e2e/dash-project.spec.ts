import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Fiche projet : tableau de bord (Synthèse)", () => {
  test("tuiles jalons / actions / risques / journal, à faire maintenant, échéancier, puis informations et historique", async ({ page }) => {
    await login(page, "cdp@exemple.test");
    await page.goto("/projects?view=liste");
    await page.locator("main table a[href^='/projects/']").first().click();
    await expect(page.getByRole("link", { name: "Synthèse" })).toHaveAttribute("aria-current", "page");
    for (const label of ["Jalons atteints", "Actions ouvertes", "Risques ouverts", "Journal (30 j)"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    for (const h of ["À faire maintenant", "Échéancier", "Historique des statuts"]) await expect(page.getByRole("heading", { name: h })).toBeVisible();
    expect(await page.locator("#projet-focus ol > li").count()).toBeLessThanOrEqual(5);
    await page.getByRole("link", { name: /^Actions ouvertes/ }).click();
    await expect(page).toHaveURL(/tab=actions/, { timeout: 15_000 });
  });
});
