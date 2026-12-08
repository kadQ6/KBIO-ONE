import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Documents : tableau de bord", () => {
  test("tuiles, projets les plus documentés, types, puis la liste ; une recherche n'affiche que la liste", async ({ page }) => {
    await login(page, "cdp@exemple.test");
    await page.goto("/resources?tab=documents");
    await expect(page.getByRole("link", { name: "Documents", exact: true })).toHaveAttribute("aria-current", "page");
    for (const label of ["Documents rattachés", "Ajoutés (30 j)", "PV d'intervention", "En attente de rattachement"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    for (const h of ["Projets les plus documentés", "Par type", "Tous les documents"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    await page.goto("/resources?tab=documents&q=zzzz-introuvable");
    await expect(page.getByText("Documents rattachés", { exact: true })).toHaveCount(0);
  });
});
