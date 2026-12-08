import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Recherche : tableau de bord", () => {
  test("sans requête : tuiles, derniers modifiés, contenu par type ; avec requête : filtre par type", async ({ page }) => {
    await login(page, "cdp@exemple.test");
    await page.goto("/search");
    for (const label of ["Éléments consultables", "Projets", "Équipements", "Modifiés (7 j)"]) await expect(page.locator("main").getByText(label, { exact: true }).first()).toBeVisible();
    for (const h of ["Derniers éléments modifiés", "Contenu par type"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();

    await page.getByRole("searchbox", { name: "Recherche", exact: true }).fill("installation");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/q=installation/);
    const nav = page.getByRole("navigation", { name: "Filtrer les résultats par type" });
    await expect(nav.getByRole("link", { name: /^Tout/ })).toHaveAttribute("aria-current", "page");
    const project = nav.getByRole("link", { name: /^Projet\d/ });
    if (await project.count()) {
      await project.click();
      await expect(page).toHaveURL(/type=project/);
      await expect(page.locator("main ul li a").filter({ hasNotText: "Projet" })).toHaveCount(0);
    }
  });
});
