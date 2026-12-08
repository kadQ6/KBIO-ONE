import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Finances : tableau de bord", () => {
  test("finance : tuiles, à faire maintenant, banque, flux, ancienneté ; les autres vues restent accessibles", async ({ page }) => {
    await login(page, "finance@exemple.test");
    await page.goto("/finance");
    await expect(page.getByRole("link", { name: "Tableau de bord" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(/^Encaissé en /)).toBeVisible();
    await expect(page.getByText(/^Décaissé en /)).toBeVisible();
    await expect(page.getByText("Fournisseurs à payer", { exact: true })).toBeVisible();
    for (const h of ["À faire maintenant", "Banque", "Encaissements et décaissements", "Créances par ancienneté"]) {
      await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
    }
    expect(await page.locator("#a-faire ol > li").count()).toBeLessThanOrEqual(5);
    await page.goto("/finance?view=tresorerie&ccy=EUR");
    await expect(page.getByRole("region", { name: "Indicateurs direction" })).toBeVisible();
  });

  test("technicien : finances inaccessibles", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await page.goto("/finance");
    await expect(page.getByText("Page introuvable.")).toBeVisible();
  });
});
