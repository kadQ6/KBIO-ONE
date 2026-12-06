import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("navigation mobile et Aujourd'hui", async ({ page }) => {
  await login(page, "cdp@exemple.test");
  const nav = page.locator("nav[aria-label='Navigation principale']").last();
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name: "Projets" }).click();
  await expect(page).toHaveURL(/\/projects/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test("terrain sur téléphone : une étape par écran, choix du résultat en gros boutons", async ({ page }) => {
  await login(page, "tech@exemple.test");
  await page.goto("/field");
  await page.getByRole("button", { name: "Nouvelle intervention" }).click();
  await expect(page.getByText("Étape 1 sur 5 · Intervention")).toBeVisible();
  for (const next of ["Équipements", "Travaux et mesures", "Réserves et photos", "Résultat et signature"]) {
    await page.getByRole("button", { name: `Suivant : ${next}` }).click();
  }
  await expect(page.getByText("Étape 5 sur 5 · Résultat et signature")).toBeVisible();
  const conforme = page.getByRole("button", { name: "Conforme", exact: true });
  await conforme.click();
  await expect(conforme).toHaveAttribute("aria-pressed", "true");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});
