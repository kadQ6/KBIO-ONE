import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

test.describe("fichiers : export Excel / CSV / PDF, import Excel / CSV, dépôt de documents", () => {
  test("taux de change : trois exports, modèle, import CSV avec une ligne en erreur", async ({ page }) => {
    const id = uniq();
    // Devise fictive aléatoire : un seul taux par paire et par jour, le test doit pouvoir être rejoué
    const ccy = `Q${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
    await login(page, "admin@exemple.test");
    await page.goto("/purchases?view=fx");
    for (const [label, ext] of [["Excel (.xlsx)", "xlsx"], ["CSV (Excel, séparateur ;)", "csv"], ["PDF (impression)", "pdf"]] as const) {
      await page.getByText("Exporter", { exact: true }).click();
      const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: label }).click()]);
      expect(dl.suggestedFilename()).toMatch(new RegExp(`^taux-de-change-\\d{4}-\\d{2}-\\d{2}\\.${ext}$`));
    }
    await page.getByRole("button", { name: "Importer" }).click();
    const [tpl] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: /Télécharger le modèle Excel/ }).click()]);
    expect(tpl.suggestedFilename()).toBe("modele-taux-de-change.xlsx");
    const csv = `Devise de base;Devise cotée;Taux (1 base = x cotée);Date du taux;Source\nEUR;${ccy};655,957;08/12/2026;[FICTIF] import ${id}\nEUR;EUR;1;2026-12-08;[FICTIF] erreur ${id}\n`;
    await page.setInputFiles("dialog[open] input[name=file]", { name: `taux-${id}.csv`, mimeType: "text/csv", buffer: Buffer.from(csv) });
    await page.getByRole("button", { name: "Analyser le fichier" }).click();
    await expect(page.getByText("2 ligne(s) lue(s) : 1 prête(s) à importer, 1 en erreur (ignorées).")).toBeVisible();
    await page.getByRole("button", { name: "Importer 1 ligne(s)" }).click();
    await expect(page.getByText("1 enregistrement(s) créé(s).")).toBeVisible();
    await page.locator("dialog[open]").getByRole("button", { name: "Fermer" }).last().click();
    await page.reload();
    await expect(page.getByText(`[FICTIF] import ${id}`)).toBeVisible();
    await expect(page.getByText(`[FICTIF] erreur ${id}`)).toHaveCount(0);

    // Même fichier confirmé une seconde fois : rien n'est recréé sans confirmation explicite
    await page.getByRole("button", { name: "Importer" }).click();
    await page.setInputFiles("dialog[open] input[name=file]", { name: `taux-${id}.csv`, mimeType: "text/csv", buffer: Buffer.from(csv) });
    await page.getByRole("button", { name: "Analyser le fichier" }).click();
    await page.getByRole("button", { name: "Importer 1 ligne(s)" }).click();
    await expect(page.getByText("Ce fichier a déjà été importé ici")).toBeVisible();
    await expect(page.getByRole("button", { name: "Réimporter quand même (1 lignes)" })).toBeVisible();
  });

  test("lecture : export oui, import non ; technicien : pas d'export des factures", async ({ page }) => {
    await login(page, "lecture@exemple.test");
    await page.goto("/purchases?view=fournisseurs");
    await expect(page.getByText("Exporter", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Importer" })).toHaveCount(0);
    await login(page, "tech@exemple.test");
    const r = await page.request.get("/data/invoice?format=csv");
    expect(r.status()).toBe(404);
  });
});
