import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed : cdp responsable, tech membre
const iso = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test.describe("GMAO par projet", () => {
  test("base → équipement → demande à l'arrêt → OT/intervention → résolution → planning → budget ; lecture seule", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const name = `[FICTIF] Échographe ${id}`;
    page.on("dialog", (d) => void d.accept());
    await login(page, "cdp@exemple.test");

    // Bases GMAO → base du projet
    await page.goto("/biomedical");
    await page.getByRole("link", { name: new RegExp(PROJECT) }).first().click();
    await expect(page.getByRole("heading", { name: `GMAO — ${PROJECT}` })).toBeVisible();
    const base = page.url().split("?")[0]!;

    // Parc : nouvel équipement rattaché à la base
    await page.goto(`${base}?tab=parc`);
    await page.getByRole("button", { name: "Nouvel équipement" }).click();
    await page.fill("dialog[open] #f-equipment-designation", name);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.goto(`${base}?tab=parc&q=${id}`);
    await expect(page.getByRole("link", { name: new RegExp(`Échographe ${id}`) })).toBeVisible();

    // Demande urgente, équipement à l'arrêt → équipement en panne
    await page.goto(`${base}?tab=demandes`);
    await page.getByRole("button", { name: "Nouvelle demande" }).click();
    await page.fill("dialog[open] #f-workOrder-title", `[FICTIF] Sonde HS ${id}`);
    const opt = await page.locator("dialog[open] #f-workOrder-equipment_id option", { hasText: `Échographe ${id}` }).getAttribute("value");
    await page.selectOption("dialog[open] #f-workOrder-equipment_id", opt!);
    await page.selectOption("dialog[open] #f-workOrder-priority", "urgente");
    await page.locator("dialog[open] input[name=equipment_down]").check();
    await page.fill("dialog[open] #f-workOrder-requested_by", "[FICTIF] Service imagerie");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    const row = page.getByRole("row").filter({ hasText: `Sonde HS ${id}` });
    await expect(row.getByText("À l'arrêt")).toBeVisible();
    await expect(row.getByText(/^DI-\d{4}-\d{5}/)).toBeVisible();
    await page.goto(`${base}?tab=parc&q=${id}`);
    await expect(page.getByRole("row").filter({ hasText: `Échographe ${id}` }).getByText("En panne")).toBeVisible();

    // OT → intervention corrective créée et liée
    await page.goto(`${base}?tab=demandes`);
    await row.getByRole("button", { name: "Créer l'intervention" }).click();
    await page.waitForURL(/\/biomedical\/interventions\//);
    await expect(page.getByRole("heading", { name: new RegExp(`Sonde HS ${id}`) })).toBeVisible();

    // Résolution (texte obligatoire) → équipement de nouveau en service
    await page.goto(`${base}?tab=demandes`);
    await expect(row.getByText("En cours")).toBeVisible();
    await row.getByRole("button", { name: "Résoudre" }).click();
    await row.getByRole("textbox", { name: "Résolution (obligatoire)" }).fill("[FICTIF] Sonde remplacée");
    await row.locator("form button[type=submit]").click();
    await expect(row.getByText("Résolu", { exact: true })).toBeVisible();
    await page.goto(`${base}?tab=parc&q=${id}`);
    await expect(page.getByRole("row").filter({ hasText: `Échographe ${id}` }).getByText("En service")).toBeVisible();

    // Plan de maintenance échu → planning « en retard »
    await page.getByRole("link", { name: new RegExp(`Échographe ${id}`) }).click();
    await page.getByRole("button", { name: "Nouveau plan" }).click();
    await page.fill("dialog[open] #f-maintenancePlan-label", `[FICTIF] Préventif annuel ${id}`);
    await page.fill("dialog[open] #f-maintenancePlan-next_due_on", iso(-10));
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.goto(`${base}?tab=planning&year=${iso(-10).slice(0, 4)}`);
    await expect(page.getByRole("row").filter({ hasText: `Préventif annuel ${id}` }).getByTitle("En retard")).toBeVisible();

    // Tableau de bord : indicateurs calculés (définitions disponibles)
    await page.goto(base);
    await expect(page.getByText("Disponibilité", { exact: true })).toBeVisible();
    await expect(page.getByText("Définitions des indicateurs")).toBeVisible();

    // Budget : ligne « Pièces » (remplacée si elle existe) et coût saisi
    const year = new Date().getUTCFullYear();
    await page.goto(`${base}?tab=budget&year=${year}`);
    const pieces = page.getByRole("row").filter({ hasText: /^Pièces/ });
    if (await pieces.getByRole("button", { name: "Supprimer" }).count()) await pieces.getByRole("button", { name: "Supprimer" }).click();
    await expect(pieces.getByRole("button", { name: "Supprimer" })).toHaveCount(0);
    await page.getByRole("button", { name: "Ligne de budget" }).click();
    await page.selectOption("dialog[open] #f-gmaoBudgetLine-category", "pieces");
    await page.fill("dialog[open] #f-gmaoBudgetLine-amount", "1000");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(pieces.getByRole("button", { name: "Supprimer" })).toHaveCount(1);
    await page.getByRole("button", { name: "Nouveau coût" }).click();
    await page.fill("dialog[open] #f-maintenanceCost-label", `[FICTIF] Sonde ${id}`);
    await page.fill("dialog[open] #f-maintenanceCost-amount", "250");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.getByRole("row").filter({ hasText: `Sonde ${id}` })).toBeVisible();

    // Lecture : consultation sans écriture
    await login(page, "lecture@exemple.test");
    await page.goto(`${base}?tab=demandes`);
    await expect(page.getByRole("row").filter({ hasText: `Sonde HS ${id}` })).toBeVisible();
    await expect(page.getByRole("button", { name: "Nouvelle demande" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Paramètres GMAO" })).toHaveCount(0);
  });
});
