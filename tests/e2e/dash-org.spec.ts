import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const SEED_ORG = "[FICTIF] Hôpital Général de Démo"; // client du projet de démo (seed)

test.describe("Fiche organisation 360°", () => {
  test("chef de projet : nouvelle organisation sans contact → à faire, ajout du contact depuis la fiche", async ({ page }) => {
    const name = `[FICTIF] Hôpital Fiche ${uniq()}`;
    await login(page, "cdp@exemple.test");
    await createOrg(page, name, "Hôpital");
    await page.getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Fil d'Ariane" }).getByRole("link", { name: "Organisations" })).toBeVisible();
    const focus = page.locator("#org-a-faire");
    await expect(focus.getByText("Aucun contact")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Fiche complète (1/6)" })).toBeVisible();

    await page.locator("#org-contacts").getByRole("button", { name: "Nouveau contact" }).click();
    await page.fill("dialog[open] #f-contact-last_name", "[FICTIF] Martin");
    await expect(page.locator("dialog[open] #f-contact-organization_id")).toHaveValue(/[0-9a-f-]{36}/);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.locator("#org-contacts").getByText("[FICTIF] Martin")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Fiche complète (2/6)" })).toBeVisible();
    await expect(focus.getByText("Rien d'urgent pour cette organisation.")).toBeVisible();
  });

  test("lecture : fiche ouverte depuis l'annuaire, projets liés, aucune modification ni finance ; accessibilité", async ({ page }) => {
    await login(page, "lecture@exemple.test");
    await page.goto(`/resources?tab=organizations&q=${encodeURIComponent(SEED_ORG)}`);
    await page.getByRole("link", { name: SEED_ORG }).click();
    await expect(page.getByRole("heading", { level: 1, name: SEED_ORG })).toBeVisible();
    await expect(page.locator("#org-projets").getByRole("link", { name: /^DEMO-/ }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Modifier" })).toHaveCount(0);
    await expect(page.getByText("Reste à encaisser")).toHaveCount(0);
    const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(a11y.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  });

  test("direction : reste à encaisser visible ; le client d'un projet mène à sa fiche", async ({ page }) => {
    await login(page, "direction@exemple.test");
    await page.goto(`/resources?tab=organizations&q=${encodeURIComponent(SEED_ORG)}`);
    await page.getByRole("link", { name: SEED_ORG }).click();
    await expect(page.getByText("Reste à encaisser")).toBeVisible();
    const project = page.locator("#org-projets").getByRole("link", { name: /^DEMO-/ }).first();
    await project.click();
    await page.getByRole("link", { name: SEED_ORG }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: SEED_ORG })).toBeVisible();
  });
});
