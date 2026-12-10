import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed (DJF) : cdp responsable
const month = new Date().toISOString().slice(0, 7);

test.describe("RH projets (Ressources)", () => {
  test("finance : personne, coût mensuel, affectation → bilan ; chef de projet : coût agrégé sans salaire ; technicien : pas d'onglet RH", async ({ page }) => {
    test.setTimeout(120_000);
    const name = `[FICTIF] Charles ${uniq()}`;
    page.on("dialog", (d) => void d.accept());
    await login(page, "finance@exemple.test");

    await page.goto("/resources?tab=hr");
    await page.getByRole("button", { name: "Nouvelle personne" }).click();
    await page.fill("dialog[open] #f-hrPerson-full_name", name);
    await page.fill("dialog[open] #f-hrPerson-job_title", "Ingénieur biomédical");
    const entity = await page.locator("dialog[open] #f-hrPerson-employer_entity_id option").nth(1).getAttribute("value");
    await page.selectOption("dialog[open] #f-hrPerson-employer_entity_id", entity!);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("link", { name: new RegExp(name.replace(/[[\]]/g, "\\$&")) }).click();
    await page.waitForURL(/\/resources\/hr\//);
    const personUrl = page.url();

    // Coût employeur mensuel (DJF) puis affectation 50 % au projet sur le mois courant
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
    await expect(page.getByRole("link", { name: new RegExp(PROJECT) }).first()).toBeVisible();
    const projectHref = (await page.getByRole("link", { name: new RegExp(PROJECT) }).first().getAttribute("href"))!.split("?")[0];
    const balance = page.getByRole("heading", { name: "Bilan par projet" }).locator("xpath=..");
    await expect(balance).toContainText(/200\s000/);

    // Sur-affectation refusée (total > 100 % sur le mois)
    await page.getByRole("button", { name: "Affecter à un projet" }).click();
    // Nécessite un second projet (absent d'une base neuve) : contrôle sauté sinon
    const options = form.locator("select option");
    const other = (await options.count()) > 2 ? await options.nth(2).getAttribute("value") : null;
    if (other && other !== opt) {
      await form.locator("select").selectOption(other);
      await form.getByLabel("% du temps").fill("60");
      await form.getByRole("button", { name: "Affecter", exact: true }).click();
      await expect(form.getByRole("alert")).toContainText("supérieure à 100 %");
    }

    // Équipes : compétence, mission, indisponibilité qui la chevauche (alerte), recherche par compétence
    const skill = `Oxygène-${uniq()}`;
    await page.goto(personUrl);
    await page.getByRole("button", { name: "Modifier" }).click();
    await page.fill("dialog[open] #f-hrPerson-skills", skill);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    const day = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
    await page.getByRole("button", { name: "Nouvelle mission" }).click();
    await page.fill("dialog[open] #f-hrMission-purpose", "Installation centrale oxygène [FICTIF]");
    await page.fill("dialog[open] #f-hrMission-destination", "Djibouti");
    await page.fill("dialog[open] #f-hrMission-start_on", day(10));
    await page.fill("dialog[open] #f-hrMission-end_on", day(15));
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("button", { name: "Nouvelle indisponibilité" }).click();
    await page.fill("dialog[open] #f-hrAbsence-start_on", day(14));
    await page.fill("dialog[open] #f-hrAbsence-end_on", day(20));
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.getByText("1 mission(s) chevauchent une indisponibilité.")).toBeVisible();
    await page.goto(`/resources?tab=hr&q=${encodeURIComponent(skill)}`);
    await expect(page.getByRole("link", { name: new RegExp(name.replace(/[[\]]/g, "\\$&")) }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Missions et déplacements" })).toBeVisible();

    // Chef de projet : coût RH agrégé dans les finances du projet, fiche sans salaire
    await login(page, "cdp@exemple.test");
    await page.goto(`${projectHref}?tab=finances`);
    await expect(page.getByRole("heading", { name: "Coûts RH" })).toBeVisible();
    // Confidentialité : charge en mois-ETP seulement, aucun montant RH (le salaire ne peut pas être déduit)
    await expect(page.locator("#couts-rh")).toContainText("Charge affectée (mois-ETP)");
    await expect(page.locator("#couts-rh")).not.toContainText("Engagé (mois affectés)");
    await expect(page.locator("#couts-rh")).toContainText("Les montants RH sont confidentiels");
    await page.goto(personUrl);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByText("Salaire brut mensuel")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Bilan par projet" })).toHaveCount(0);
    await expect(page.locator("#rh-affectations").getByText(month.slice(0, 4)).first()).toBeVisible();

    // Technicien : pas d'onglet RH, fiche inaccessible
    await login(page, "tech@exemple.test");
    await page.goto("/resources?tab=hr");
    await expect(page.getByRole("link", { name: "RH", exact: true })).toHaveCount(0);
    const res = await page.goto(personUrl);
    expect(res?.status()).toBe(404);
  });
});
