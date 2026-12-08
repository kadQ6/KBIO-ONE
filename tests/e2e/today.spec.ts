import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Aujourd'hui : tableau de bord", () => {
  test("direction : tuiles, priorités, portefeuille, 14 jours, créances ; onglet « Tout le détail »", async ({ page }) => {
    await login(page, "admin@exemple.test");
    await page.goto("/today");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    for (const label of ["Ma semaine", "Pipeline pondéré", "Santé des projets"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.getByText(/^Encaissé en /)).toBeVisible();
    for (const h of ["Mes 3 priorités du jour", "Portefeuille", "Les 14 prochains jours", "Créances échues"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    // Au plus 3 priorités
    expect(await page.locator("#focus ol > li").count()).toBeLessThanOrEqual(3);
    // La frise couvre 14 jours
    await expect(page.locator("#quatorze-jours ol > li")).toHaveCount(14);
    await page.getByRole("link", { name: "Tout le détail" }).click();
    await expect(page).toHaveURL(/vue=tout/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: /^Décisions attendues/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Alertes/ })).toBeVisible();
  });

  test("technicien : ni encaissements, ni pipeline, ni créances", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/today");
    await expect(page.getByRole("heading", { name: "Mes 3 priorités du jour" })).toBeVisible();
    await expect(page.getByText("Ma semaine", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Encaissé en /)).toHaveCount(0);
    await expect(page.getByText("Pipeline pondéré", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Créances échues" })).toHaveCount(0);
  });
});
