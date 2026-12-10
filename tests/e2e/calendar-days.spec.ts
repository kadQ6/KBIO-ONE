import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed
const iso = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("Aujourd'hui › frise 14 jours : jour cliquable, période suivante / précédente, retour à aujourd'hui", async ({ page }) => {
  test.setTimeout(90_000);
  const title = `[FICTIF] Réception lot ${uniq()}`;
  const far = iso(20);
  await login(page, "cdp@exemple.test");
  await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
  await page.getByRole("link", { name: PROJECT, exact: true }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  await page.goto(`${page.url().split("?")[0]}?tab=planning`);
  await page.getByRole("button", { name: "Nouveau jalon" }).click();
  await page.fill("dialog[open] #f-milestone-title", title);
  await page.fill("dialog[open] #f-milestone-due_date", far);
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await page.goto("/today");
  const cal = page.locator("#quatorze-jours");
  await expect(cal.locator("ol > li")).toHaveCount(14);
  // Jalon à J+20 : hors de la première période, visible après « Suivant »
  await expect(cal.locator(`a[href*="jour=${far}"]`)).toHaveCount(0);
  await cal.getByRole("link", { name: "14 jours suivants" }).click();
  await page.waitForURL(/cal=/);
  await expect(cal.getByRole("heading", { name: /^Période du / })).toBeVisible();
  await cal.locator(`a[href*="jour=${far}"]`).click();
  await page.waitForURL(new RegExp(`jour=${far}`));
  await expect(cal.locator(`a[href*="jour=${far}"]`)).toHaveCount(0); // jour sélectionné : le lien le referme
  await expect(cal.locator('[aria-current="date"]')).toHaveCount(1);
  await expect(cal.locator("#jour-detail")).toContainText(title);
  // Un jour sans élément
  const empty = cal.locator('ol a:not([aria-current])').last();
  await empty.click();
  await expect(cal.locator("#jour-detail h3")).toBeVisible();
  await expect(cal.locator("#jour-detail")).not.toContainText(title);
  // Période précédente, puis retour à aujourd'hui
  await cal.getByRole("link", { name: "14 jours précédents" }).click();
  await expect(cal.getByRole("heading", { name: "Les 14 prochains jours", exact: true })).toBeVisible();
  await cal.getByRole("link", { name: "14 jours précédents" }).click();
  await expect(cal.getByRole("heading", { name: /^Période du / })).toBeVisible();
  await cal.getByRole("link", { name: /^aujourd'hui$/i }).click();
  await expect(cal.getByRole("heading", { name: "Les 14 prochains jours", exact: true })).toBeVisible();
  await expect(cal.locator('[aria-current="date"]')).toHaveCount(1);
  await expect(cal.locator("#jour-detail h3")).toContainText(/aujourd'hui/i);
});
