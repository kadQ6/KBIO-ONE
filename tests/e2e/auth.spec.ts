import { expect, test } from "@playwright/test";

test("refuse un mauvais mot de passe sans divulguer la cause", async ({ page }) => {
  await page.goto("/login");
  await page.fill("#email", "inconnu@exemple.test");
  await page.fill("#password", "mauvais-mot-de-passe-1");
  await page.click("button[type=submit]");
  await expect(page.getByText("Identifiants invalides.")).toBeVisible();
});

test("redirige vers la connexion sans session", async ({ page }) => {
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/login/);
});
