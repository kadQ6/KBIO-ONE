import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Ressources : tableau de bord", () => {
  test("direction : tuiles annuaire et équipe, à faire maintenant, types, documents, charge ; recherche → liste", async ({ page }) => {
    await login(page, "direction@exemple.test");
    await page.goto("/resources");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    for (const label of ["Organisations", "Contacts", "Sites", "Équipe"]) await expect(page.locator("main").getByText(label, { exact: true }).first()).toBeVisible();
    for (const h of ["À faire maintenant", "Organisations par type", "Documents récents", "Charge de l'équipe ce mois"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    expect(await page.locator("#ressources-focus ol > li").count()).toBeLessThanOrEqual(5);
    await page.getByRole("link", { name: "Annuaire" }).click();
    await expect(page).toHaveURL(/tab=organizations/, { timeout: 15_000 });
    await page.goto("/resources?q=zzzz-introuvable");
    await expect(page.getByRole("link", { name: "Annuaire" })).toHaveAttribute("aria-current", "page");
  });

  test("lecture : pas d'équipe (droits RH) mais documents sur 30 jours", async ({ page }) => {
    await login(page, "lecture@exemple.test");
    await page.goto("/resources");
    await expect(page.getByText("Documents (30 j)", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Charge de l'équipe ce mois" })).toHaveCount(0);
  });
});
