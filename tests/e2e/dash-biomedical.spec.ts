import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Biomédical : tableau de bord", () => {
  test("admin : tuiles, à faire, bases, échéancier 8 semaines, types ; onglet Inventaire → parc", async ({ page }) => {
    await login(page, "admin@exemple.test");
    await page.goto("/biomedical");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    for (const label of ["Parc", "Préventif en retard", "Interventions en cours", "Autorisations suspendues"]) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }
    for (const h of ["À faire maintenant", "Bases GMAO", "Échéancier préventif — 8 semaines", "Interventions par type (6 mois)"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    expect(await page.locator("#bio-focus ol > li").count()).toBeLessThanOrEqual(5);
    await expect(page.locator("#bio-echeancier ol > li")).toHaveCount(8);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    await page.getByRole("link", { name: "Inventaire" }).click();
    await expect(page).toHaveURL(/view=parc/, { timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Nouvel équipement" })).toBeVisible();
  });

  test("technicien : tableau de bord sans donnée financière ; une recherche sans vue reste sur le parc", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/biomedical");
    await expect(page.getByRole("heading", { name: "À faire maintenant" })).toBeVisible();
    await expect(page.getByText(/€|EUR/)).toHaveCount(0);
    await page.goto("/biomedical?q=bloc");
    await expect(page.getByRole("heading", { name: "À faire maintenant" })).toHaveCount(0);
  });
});
