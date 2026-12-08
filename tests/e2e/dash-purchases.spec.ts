import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Achats : tableau de bord", () => {
  test("direction : tuiles, à faire maintenant, fournisseurs, flux ; autres vues joignables", async ({ page }) => {
    await login(page, "admin@exemple.test");
    await page.goto("/purchases");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(/^Engagé en /)).toBeVisible();
    for (const label of ["À approuver", "En attente de livraison", "Facturé > commandé"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    for (const h of ["À faire maintenant", "Principaux fournisseurs (12 mois)", "Flux des commandes (12 mois)"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    expect(await page.locator("#achats-focus ol > li").count()).toBeLessThanOrEqual(5);
    await expect(page.locator("#achats-flux ol > li")).toHaveCount(5);
    await page.getByRole("link", { name: "Comparateur de devis" }).click();
    await expect(page).toHaveURL(/view=comparateur/, { timeout: 15_000 });
  });

  test("lecture : ni écart de facturation (droits finance), ni bouton Approuver", async ({ page }) => {
    await login(page, "lecture@exemple.test");
    await page.goto("/purchases");
    await expect(page.getByRole("heading", { name: "À faire maintenant" })).toBeVisible();
    await expect(page.getByText("Facturé > commandé", { exact: true })).toHaveCount(0);
    await expect(page.locator("#achats-flux ol > li")).toHaveCount(4);
    await expect(page.locator("#achats-focus").getByRole("link", { name: "Approuver", exact: true })).toHaveCount(0);
  });
});
