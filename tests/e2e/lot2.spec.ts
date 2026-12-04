import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { login, uniq } from "./helpers";

const dialog = (page: Page) => page.locator("dialog[open]");

async function changeStage(page: Page, label: string, reason = "") {
  await page.getByRole("button", { name: "Changer d'étape" }).click();
  await dialog(page).locator("#stage-target").selectOption({ label });
  if (reason) await dialog(page).locator("#stage-reason").fill(reason);
  await dialog(page).getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialog(page)).toHaveCount(0);
}

test.describe("parcours Business (lot 2)", () => {
  test("opportunité → Go/No-Go → consultation → import devis → comparatif → offre → projet", async ({ page, browser }) => {
    const id = uniq();
    await login(page, "cdp@exemple.test");

    // Opportunité
    await page.goto("/business?reset=1");
    await page.getByRole("button", { name: "Nouvelle opportunité" }).click();
    await page.fill("#f-opportunity-title", `[FICTIF] Opportunité E2E ${id}`);
    await page.selectOption("#f-opportunity-legal_entity_id", { label: "DEMO-FR — [FICTIF] Démo Ingénierie France" });
    await page.selectOption("#f-opportunity-client_org_id", { label: "[FICTIF] Hôpital Général de Démo" });
    await page.fill("#f-opportunity-next_action", "Qualifier le besoin");
    await dialog(page).locator("button[type=submit]").click();
    await page.getByRole("link", { name: new RegExp(`Opportunité E2E ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Opportunité E2E ${id}` })).toBeVisible();
    const oppUrl = page.url();

    // Workflow : motif exigé à la sortie de Go/No-Go
    await changeStage(page, "Qualifiée");
    await changeStage(page, "Go / No-Go");
    await page.getByRole("button", { name: "Changer d'étape" }).click();
    await dialog(page).locator("#stage-target").selectOption({ label: "Go → Consultation" });
    await expect(dialog(page).getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    await dialog(page).locator("#stage-reason").fill("Client connu, marge cible atteignable");
    await dialog(page).getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.locator("main").getByText("Go", { exact: true })).toBeVisible();
    await expect(page.getByText("« Client connu, marge cible atteignable »")).toBeVisible();

    // Consultation + besoins
    await page.getByRole("link", { name: "Consultations" }).click();
    await page.getByRole("button", { name: "Nouvelle consultation" }).click();
    await page.fill("dialog[open] #f-rfq-title", "Consultation imagerie");
    await page.fill("dialog[open] #f-rfq-lot", "Lot A");
    await dialog(page).locator("button[type=submit]").click();
    for (const [designation, ref, qty] of [["Échographe portable", "ECHO-P", "2"], ["Sonde cardiaque", "", "2"]]) {
      await page.getByRole("button", { name: "Ajouter" }).first().click();
      await page.fill("dialog[open] #f-requirement-designation", designation!);
      if (ref) await page.fill("dialog[open] #f-requirement-reference", ref);
      await page.fill("dialog[open] #f-requirement-quantity", qty!);
      await dialog(page).locator("button[type=submit]").click();
      await expect(page.getByRole("button", { name: designation })).toBeVisible();
    }

    // Import d'un devis XLSX : aperçu, provenance, création ; réimport sans doublon
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Offre");
    ws.addRow(["Fournisseur fictif"]);
    ws.addRow(["Réf.", "Désignation", "Qté", "PU HT", "Total HT"]);
    ws.addRow(["ECHO-P", "Échographe portable couleur", 2, 12000, 24000]);
    ws.addRow(["SC-1", "Sonde cardiaque phased array", 2, "2 500,00", "5 000,00"]);
    ws.addRow(["OPT-1", "Logiciel cardio (option)", 1, 3000, 3000]);
    ws.addRow(["", "Total HT", "", "", 32000]);
    const file = { name: `devis-${id}.xlsx`, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(await wb.xlsx.writeBuffer()) };

    await page.getByRole("button", { name: "Importer un devis" }).click();
    await dialog(page).locator("input[type=file]").setInputFiles(file);
    await dialog(page).getByRole("button", { name: "Analyser" }).click();
    await expect(dialog(page).getByText("En-tête détecté ligne 2")).toBeVisible();
    await expect(dialog(page).getByText("Échographe portable couleur")).toBeVisible();
    await expect(dialog(page).locator("tbody").getByText("Total HT", { exact: true })).toHaveCount(0);
    await expect(dialog(page).locator("tbody tr")).toHaveCount(3);
    await dialog(page).locator("#imp-sup").selectOption({ label: "[FICTIF] Fournisseur Médical Démo" });
    await dialog(page).getByRole("button", { name: "Créer le devis (3 ligne(s))" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await page.locator("details summary").filter({ hasText: "[FICTIF] Fournisseur Médical Démo" }).click();
    await expect(page.getByText("ligne 3 du fichier")).toBeVisible();

    await page.getByRole("button", { name: "Importer un devis" }).click();
    await dialog(page).locator("input[type=file]").setInputFiles(file);
    await dialog(page).getByRole("button", { name: "Analyser" }).click();
    await expect(dialog(page).getByText("déjà été importé")).toBeVisible();
    await page.keyboard.press("Escape");

    // Comparatif : rapprochements proposés puis validés, export Excel
    await page.goto(`${oppUrl}?tab=comparatif`);
    await page.getByRole("button", { name: "Proposer les rapprochements" }).click();
    await expect(page.getByText("2 proposition(s) à valider")).toBeVisible();
    for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Valider le rapprochement" }).first().click();
    await expect(page.getByRole("button", { name: "Valider le rapprochement" })).toHaveCount(0);
    await expect(page.locator("li").filter({ hasText: "Logiciel cardio (option)" })).toBeVisible();
    await expect(page.getByLabel(/Brouillon pour/)).toHaveValue(/Éléments hors périmètre demandé/);
    await expect(page.getByText("Coût rendu (EUR)")).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Exporter en Excel" }).click();
    const xlsx = await (await download).path();
    const out = new ExcelJS.Workbook();
    await out.xlsx.readFile(xlsx);
    expect(out.worksheets.map((w) => w.name)).toEqual(["Comparatif", "Conditions", "Hors périmètre"]);
    expect(String(out.getWorksheet("Comparatif")!.getRow(4).getCell(3).value)).toBe("Échographe portable");

    // Chiffrage : reprise du devis (marge 20 %), validation réservée à la direction
    await page.getByRole("link", { name: "Chiffrage & offre" }).click();
    await page.getByRole("button", { name: "Créer le chiffrage (v1)" }).click();
    await page.locator("#aq-quote").selectOption({ index: 1 });
    await page.fill("#aq-margin", "20");
    await page.getByRole("button", { name: "Ajouter au chiffrage" }).click();
    await expect(page.getByText("Coût total")).toBeVisible();
    // 2×12000 + 2×2500 = 29 000 € ; vente +20 % = 34 800 €
    await expect(page.locator("dd").filter({ hasText: "29 000,00 EUR" })).toBeVisible();
    await expect(page.locator("dd").filter({ hasText: "34 800,00 EUR" })).toBeVisible();
    await expect(page.getByText("Validation par la direction")).toBeVisible();

    const dir = await (await browser.newContext()).newPage();
    await login(dir, "direction@exemple.test");
    await dir.goto(`${oppUrl}?tab=offre`);
    await dir.getByRole("button", { name: "Valider l'offre" }).click();
    await expect(dir.getByText("Version validée : contenu figé")).toBeVisible();
    await dir.getByRole("button", { name: "Marquer envoyée" }).click();
    await expect(dir.getByText(/envoyée le/)).toBeVisible();

    // Gagnée → projet créé une seule fois
    await page.goto(oppUrl);
    await changeStage(page, "Chiffrage");
    await changeStage(page, "Offre envoyée");
    await changeStage(page, "Gagnée", "Attribution notifiée (fictif)");
    await page.getByRole("button", { name: "Créer le projet" }).click();
    await page.waitForURL(/\/projects\//);
    await expect(page.getByRole("heading", { name: `[FICTIF] Opportunité E2E ${id}` })).toBeVisible();
    await expect(page.getByText(/OPP-\d{4}-\d{3} v1/)).toBeVisible();
    await page.goto(oppUrl);
    await expect(page.getByRole("button", { name: "Créer le projet" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Projet DEMO-FR-\d{4}-\d{3}/ })).toBeVisible();
  });

  test("accès : technicien et autre tenant sans Business ; Aujourd'hui affiche les relances", async ({ browser }) => {
    const cdp = await (await browser.newContext()).newPage();
    await login(cdp, "cdp@exemple.test");
    await expect(cdp.getByText("Business : relances et échéances")).toBeVisible();
    await expect(cdp.getByText("Relancer le fournisseur B pour son devis")).toBeVisible();

    const tech = await (await browser.newContext()).newPage();
    await login(tech, "tech@exemple.test");
    await tech.goto("/business");
    await expect(tech.getByText("Page introuvable.")).toBeVisible();
    await tech.goto("/search?q=urgences");
    await expect(tech.getByText("Équipement du service d'urgences")).toHaveCount(0);

    const other = await (await browser.newContext()).newPage();
    await login(other, "autre@exemple.test");
    await other.goto("/business");
    await expect(other.getByText("Équipement du service d'urgences")).toHaveCount(0);
  });
});
