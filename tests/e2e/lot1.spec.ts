import { expect, test } from "@playwright/test";
import { closeRisks, login, uniq } from "./helpers";

const createdRisks: string[] = [];

test.describe("parcours projet (lot 1)", () => {
  test.afterAll(() => closeRisks(createdRisks));
  test("organisation → projet avec modèle → journal → action → Aujourd'hui → recherche", async ({ page }) => {
    const id = uniq();
    await login(page, "cdp@exemple.test");

    // Organisation
    await page.goto("/resources?tab=organizations&reset=1");
    await page.getByRole("button", { name: "Nouvelle organisation" }).click();
    await page.fill("#f-organization-name", `[FICTIF] CHU Test ${id}`);
    await page.getByLabel("Hôpital").check();
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.goto(`/resources?tab=organizations&q=${id}`); // liste paginée : filtre sur l'identifiant unique
    await expect(page.getByRole("button", { name: `[FICTIF] CHU Test ${id}` })).toBeVisible();

    // Site (rattaché au projet depuis la synthèse)
    await page.goto("/resources?tab=sites");
    await page.getByRole("button", { name: "Nouveau site" }).click();
    await page.fill("dialog[open] #f-site-name", `[FICTIF] Site ${id}`);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);

    // Projet avec jalons du modèle
    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: "Nouveau projet" }).click();
    await page.fill("#f-project-title", `[FICTIF] Projet E2E ${id}`);
    await page.selectOption("#f-project-legal_entity_id", { label: "DEMO-FR — [FICTIF] Démo Ingénierie France" });
    await page.selectOption("#f-project-project_type", "installation");
    await page.selectOption("#f-project-client_org_id", { label: `[FICTIF] CHU Test ${id}` });
    await page.locator("dialog[open] input[name=apply_template]").check();
    await page.locator("dialog[open] button[type=submit]").click();
    await page.getByRole("link", { name: new RegExp(`Projet E2E ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Projet E2E ${id}` })).toBeVisible();
    await expect(page.getByText(/DEMO-FR-\d{4}-\d{3}/).first()).toBeVisible();

    // Sites du projet : rattacher, puis retirer
    const sites = page.locator("dl > div").filter({ has: page.locator("dt", { hasText: /^Sites$/ }) });
    await sites.getByRole("combobox").selectOption({ label: `[FICTIF] Site ${id}` });
    await sites.getByRole("button", { name: "Rattacher le site" }).click();
    const chip = sites.locator("li", { hasText: `[FICTIF] Site ${id}` });
    await expect(chip).toBeVisible();
    await chip.getByRole("button", { name: "Retirer" }).click();
    await expect(chip).toHaveCount(0);

    await page.getByRole("link", { name: "Planning" }).click();
    await expect(page.getByRole("button", { name: "Mise en service" })).toBeVisible();

    // Journal (saisie rapide) puis action issue du journal
    await page.getByRole("link", { name: "Journal", exact: true }).click();
    await page.fill("#f-activity-body", `Réunion de chantier ${id} : électricien attendu lundi.`);
    await page.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText(`Réunion de chantier ${id}`)).toBeVisible();
    await page.getByRole("button", { name: "Créer une action" }).first().click();
    await page.fill("dialog[open] #f-action-title", `Confirmer électricien ${id}`);
    const me = await page.locator("dialog[open] #f-action-owner_id option", { hasText: "Camille" }).getAttribute("value");
    await page.selectOption("dialog[open] #f-action-owner_id", me!);
    await page.fill("dialog[open] #f-action-due_date", new Date().toISOString().slice(0, 10));
    await page.locator("dialog[open] button[type=submit]").click();

    // Risque critique
    await page.getByRole("link", { name: "Risques & réserves" }).click();
    await page.getByRole("button", { name: "Nouveau risque" }).click();
    await page.fill("dialog[open] #f-risk-title", `Risque ${id}`);
    createdRisks.push(`Risque ${id}`);
    await page.selectOption("dialog[open] #f-risk-probability", "5");
    await page.selectOption("dialog[open] #f-risk-impact", "4");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.getByText("20 · Critique")).toBeVisible();

    // Statut
    await page.getByRole("button", { name: "Changer le statut" }).click();
    await page.locator("dialog[open] select").selectOption("actif");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("main").getByText("Actif").first()).toBeVisible();

    // Aujourd'hui
    await page.goto("/today?vue=tout");
    await expect(page.getByText(`Confirmer électricien ${id}`)).toBeVisible();
    await expect(page.getByText(`Risque ${id}`)).toBeVisible();
    // Nettoyage : l'action du jour serait en retard demain et évincerait celles des exécutions suivantes
    await page.locator("li", { hasText: `Confirmer électricien ${id}` }).getByRole("button", { name: "Fait" }).click();
    await expect(page.getByText(`Confirmer électricien ${id}`)).toHaveCount(0);

    // Recherche
    await page.goto(`/search?q=${encodeURIComponent("chu test " + id.toLowerCase())}`);
    await expect(page.getByText(`[FICTIF] CHU Test ${id}`)).toBeVisible();
  });

  test("contrôles d'accès : technicien et lecteur", async ({ browser }) => {
    const tech = await (await browser.newContext()).newPage();
    await login(tech, "tech@exemple.test");
    await expect(tech.getByRole("link", { name: "Finances" })).toHaveCount(0);
    await tech.goto("/finance");
    await expect(tech.getByText("Page introuvable.")).toBeVisible();
    await tech.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await expect(tech.getByText("[FICTIF] Installation bloc opératoire")).toBeVisible();
    await expect(tech.getByRole("button", { name: "Nouveau projet" })).toHaveCount(0);

    const reader = await (await browser.newContext()).newPage();
    await login(reader, "lecture@exemple.test");
    await reader.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await reader.getByText("[FICTIF] Installation bloc opératoire").click();
    await reader.getByRole("link", { name: "Journal", exact: true }).click();
    await expect(reader.getByText("Saisie rapide du journal")).toHaveCount(0);

    const other = await (await browser.newContext()).newPage();
    await login(other, "autre@exemple.test");
    await other.goto("/search?q=installation");
    await expect(other.getByText("Aucun résultat")).toBeVisible();
  });
});
