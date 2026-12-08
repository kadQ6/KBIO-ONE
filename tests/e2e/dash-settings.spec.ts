import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Paramètres : tableau de bord", () => {
  test("admin : tuiles membres, entités, activité, IA ; à faire maintenant ; rôles et audit ; onglets", async ({ page }) => {
    await login(page, "admin@exemple.test");
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    for (const label of ["Membres actifs", "Entités juridiques", "Modifications (7 j)", "État de l'IA"]) {
      await expect(page.locator("main").getByText(label, { exact: true }).first()).toBeVisible();
    }
    for (const h of ["À faire maintenant", "Membres par rôle", "Modifications par donnée (7 j)"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    expect(await page.locator("#parametres-focus ol > li").count()).toBeLessThanOrEqual(5);
    await page.getByRole("link", { name: "Membres", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/members/, { timeout: 15_000 });
    await expect(page.getByRole("link", { name: "Membres", exact: true })).toHaveAttribute("aria-current", "page");
  });

  test("direction : entités et activité, sans membres ni IA", async ({ page }) => {
    await login(page, "direction@exemple.test");
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Modifications par donnée (7 j)" })).toBeVisible();
    await expect(page.getByText("Membres actifs", { exact: true })).toHaveCount(0);
    await expect(page.getByText("État de l'IA", { exact: true })).toHaveCount(0);
  });
});
