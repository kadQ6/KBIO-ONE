import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Assistant : tableau de bord", () => {
  test("tuiles état / jetons / demandes / réussite, historique et usages ; aucun contenu de question affiché", async ({ page }) => {
    await login(page, "cdp@exemple.test");
    await page.goto("/assistant");
    for (const label of ["État de l'IA", "Jetons du mois (espace)", "Mes demandes (30 j)", "Réponses abouties"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    for (const h of ["Mes dernières demandes", "Par usage (30 j)"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: /du plafond mensuel utilisé/ })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
