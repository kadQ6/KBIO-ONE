import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Inbox et Terrain : tableaux de bord", () => {
  test("Inbox : tableau par défaut, tuiles, à faire maintenant, graphiques ; listes joignables, recherche → liste", async ({ page }) => {
    await login(page, "cdp@exemple.test");
    await page.goto("/inbox");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    for (const label of ["À traiter", "Reçus sur 30 jours", "Rattachés (30 j)", "Réponses en attente"]) await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    for (const h of ["À faire maintenant", "Arrivées par source (30 j)", "Suggestions à valider"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    expect(await page.locator("#inbox-focus ol > li").count()).toBeLessThanOrEqual(5);
    await expect(page.getByRole("button", { name: "Importer dans l'Inbox" })).toBeVisible();
    await page.getByRole("link", { name: /^À traiter/ }).first().click();
    await expect(page).toHaveURL(/view=a_traiter/, { timeout: 15_000 });
    await page.goto("/inbox?q=zzzz-introuvable");
    await expect(page.getByRole("link", { name: /^À traiter/ }).first()).toHaveAttribute("aria-current", "page");
  });

  test("Terrain : tuiles et interventions en cours autour du formulaire hors ligne", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/field");
    for (const label of ["Interventions ce mois", "Brouillons synchronisés", "En attente de validation", "Heures saisies (30 j)"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    for (const h of ["Mes interventions en cours", "Par type (90 j)"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Nouvelle intervention" })).toBeVisible();
  });
});
