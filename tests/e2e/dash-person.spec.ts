import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed (DJF)
const day = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);

test.describe("Fiche équipe : tableau de bord", () => {
  test("finance : coût manquant et mois non affecté → coût, affectation, mission à confirmer ; chef de projet sans coût", async ({ page }) => {
    test.setTimeout(120_000);
    const name = `[FICTIF] Dora ${uniq()}`;
    page.on("dialog", (d) => void d.accept());
    await login(page, "finance@exemple.test");
    await page.goto("/resources?tab=hr");
    await page.getByRole("button", { name: "Nouvelle personne" }).click();
    await page.fill("dialog[open] #f-hrPerson-full_name", name);
    const entity = await page.locator("dialog[open] #f-hrPerson-employer_entity_id option").nth(1).getAttribute("value");
    await page.selectOption("dialog[open] #f-hrPerson-employer_entity_id", entity!);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("link", { name: new RegExp(name.replace(/[[\]]/g, "\\$&")) }).click();
    await page.waitForURL(/\/resources\/hr\/[0-9a-f-]{36}$/);
    const personUrl = page.url();

    // Fiche neuve : tuiles, à faire (coût, affectation), complétude
    for (const tile of ["Charge du mois", "Charge sur 6 mois", "Missions", "Coût du mois"]) await expect(page.getByText(tile, { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Non affecté", { exact: true })).toBeVisible();
    await expect(page.getByText("6 mois sans affectation")).toBeVisible();
    const focus = page.locator("#rh-a-faire");
    await expect(focus).toContainText("Renseigner le coût employeur mensuel");
    await expect(focus).toContainText(/Aucune affectation en/);
    await expect(page.locator("#rh-fiche")).toContainText("Fiche complète (2/8)");
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

    // Coût 400 000 DJF, affectation 50 % → coût du mois 200 000 DJF
    await focus.getByRole("link", { name: /Renseigner le coût/ }).click();
    await expect(page).toHaveURL(/#rh-couts$/);
    await page.getByRole("button", { name: "Nouveau coût mensuel" }).click();
    await page.fill("dialog[open] #f-hrCostRate-currency", "DJF");
    await page.fill("dialog[open] #f-hrCostRate-gross_salary", "300000");
    await page.fill("dialog[open] #f-hrCostRate-employer_charges", "100000");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("button", { name: "Affecter à un projet" }).click();
    const form = page.getByRole("form", { name: "Affecter à un projet" });
    const opt = await form.locator("select option", { hasText: PROJECT }).getAttribute("value");
    await form.locator("select").selectOption(opt!);
    await form.getByLabel("% du temps").fill("50");
    await form.getByRole("button", { name: "Affecter", exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Coût du mois 200.000.DJF/ })).toBeVisible();
    await expect(page.getByText(/Coût mensuel 400.000.DJF × charge 50 %/)).toBeVisible();
    await expect(focus).not.toContainText("Renseigner le coût employeur mensuel");
    await expect(focus).not.toContainText(/Aucune affectation en/);
    await expect(page.locator("#rh-fiche")).toContainText(`${PROJECT} (50 %)`);
    await expect(page.locator("#rh-fiche")).toContainText("Libre (50 %)");

    // Mission prévue dans 5 jours → à confirmer
    await page.getByRole("button", { name: "Nouvelle mission" }).click();
    await page.fill("dialog[open] #f-hrMission-purpose", "Recette [FICTIF]");
    await page.fill("dialog[open] #f-hrMission-destination", "Tadjourah");
    await page.fill("dialog[open] #f-hrMission-start_on", day(5));
    await page.fill("dialog[open] #f-hrMission-end_on", day(8));
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(focus).toContainText("Confirmer la mission à Tadjourah");
    await expect(page.getByText(/Tadjourah · 1 à venir/)).toBeVisible();

    // Chef de projet : pas de tuile de coût, notes de frais à la place
    await login(page, "cdp@exemple.test");
    await page.goto(personUrl);
    await expect(page.getByText("Charge du mois", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Coût du mois", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/400.000/)).toHaveCount(0);
    await expect(page.getByText("Notes de frais en attente", { exact: true })).toBeVisible();
  });
});
