import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Projets : tableau de bord", () => {
  test("par défaut : tuiles et panneaux ; onglet Liste ; une recherche affiche la liste", async ({ page }) => {
    await login(page, "admin@exemple.test");
    await page.goto("/projects");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    for (const label of ["Projets en cours", "Santé des projets", "Jalons à 30 jours", "Actions en retard"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    for (const h of ["À faire maintenant", "Portefeuille", "Jalons des 8 prochaines semaines", "Projets en cours par type"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    expect(await page.locator("#projets-focus ol > li").count()).toBeLessThanOrEqual(5);
    await expect(page.locator("#projets-jalons ol > li")).toHaveCount(8);

    await page.getByRole("link", { name: "Liste", exact: true }).click();
    await expect(page).toHaveURL(/view=liste/, { timeout: 15_000 });
    await expect(page.locator("select[name=status]")).toBeVisible();

    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await expect(page.getByRole("link", { name: "Liste", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "DEMO-DJ-2026-001" })).toBeVisible();
  });
});
