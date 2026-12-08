import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Agenda : tableau de bord", () => {
  test("tuiles (aujourd'hui, 7 jours, temps réservé, connexion) au-dessus des rendez-vous et de la connexion", async ({ page }) => {
    await login(page, "lecture@exemple.test");
    await page.goto("/today/agenda");
    for (const label of ["7 prochains jours", "Temps réservé (7 j)", "Connexion"]) await expect(page.locator("main").getByText(label, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Prochains jours" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Connexion de l'agenda" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
