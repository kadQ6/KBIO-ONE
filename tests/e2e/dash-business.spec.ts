import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Business : tableau de bord", () => {
  test("admin : tuiles, à faire maintenant, entonnoir, échéances ; l'onglet Pipeline reste accessible", async ({ page }) => {
    await login(page, "admin@exemple.test");
    await page.goto("/business");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    for (const label of ["Pipeline pondéré", "Opportunités ouvertes", "Taux de transformation (12 mois)", "Offres en attente"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    for (const h of ["À faire maintenant", "Entonnoir par étape", "Prochaines échéances (30 j)"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    expect(await page.locator("#business-focus ol > li").count()).toBeLessThanOrEqual(5);
    await expect(page.locator("#business-funnel li")).toHaveCount(7);
    await page.getByRole("link", { name: "Pipeline", exact: true }).click();
    await expect(page).toHaveURL(/view=pipeline/, { timeout: 15_000 });
    await expect(page.getByRole("link", { name: "Kanban", exact: true })).toBeVisible();
  });
});
