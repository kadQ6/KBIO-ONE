import { expect, test, type Page } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

async function importQuote(page: Page, name: string, body: string, supplier: string) {
  await page.getByRole("button", { name: "Importer un devis (XLSX/CSV)" }).click();
  await page.locator("dialog[open] input[type=file]").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(body, "utf8") });
  await page.getByRole("button", { name: "Analyser le fichier" }).click();
  await expect(page.getByText(/Aperçu \(2 lignes détectées\)/)).toBeVisible();
  await page.locator("dialog[open] select").first().selectOption({ label: supplier });
  await page.locator("dialog[open] input[maxlength='3']").fill("EUR");
  await page.getByRole("button", { name: "Importer 2 lignes" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: supplier })).toBeVisible();
}

const sp = "[\\s\\u202f\\u00a0]";

test.describe("Achats — comparateur de devis", () => {
  test("coûts rendus modifiables : moins-disant recalculé, enregistrement, montant invalide, retour au calcul, lecture seule", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const client = `[FICTIF] Hôpital cmp ${id}`, supA = `[FICTIF] Fourn. A cmp ${id}`, supB = `[FICTIF] Fourn. B cmp ${id}`;
    await login(page, "cdp@exemple.test");
    await createOrg(page, client, "Hôpital");
    await createOrg(page, supA, "Fournisseur");
    await createOrg(page, supB, "Fournisseur");

    await page.goto("/business?view=pipeline");
    await page.getByRole("button", { name: "Nouvelle opportunité" }).click();
    await page.fill("#f-opportunity-title", `[FICTIF] Consultation ${id}`);
    await page.selectOption("#f-opportunity-legal_entity_id", { label: "DEMO-FR — [FICTIF] Démo Ingénierie France" });
    await page.selectOption("#f-opportunity-client_org_id", { label: client });
    await page.fill("#f-opportunity-currency", "EUR");
    await page.locator("dialog[open] button[type=submit]").click();
    await page.getByRole("link", { name: new RegExp(`Consultation ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Consultation ${id}` })).toBeVisible();
    const oppId = page.url().split("?")[0]!.split("/").pop()!;

    // Deux devis en euros : A = 4×2 500 + 10×800 = 18 000 ; B = 4×3 000 + 10×700 = 19 000
    await page.getByRole("link", { name: "Devis", exact: true }).click();
    await importQuote(page, `cmp-a-${id}.csv`, "Réf.;Désignation;Qté;PU HT\nMON-100;Moniteur patient;4;2 500,00\nPSE-200;Pousse seringue;10;800,00\n", supA);
    await importQuote(page, `cmp-b-${id}.csv`, "Réf.;Désignation;Qté;PU HT\nMON-100;Moniteur patient;4;3 000,00\nPSE-200;Pousse seringue;10;700,00\n", supB);

    const url = `/purchases?view=comparateur&opp=${oppId}`;
    await page.goto(url);
    const table = page.getByRole("table");
    const head = (s: string) => table.getByRole("columnheader", { name: new RegExp(s.replace(/[[\].]/g, "\\$&")) });
    const input = (row: string, s: string) => page.getByLabel(`${row} · ${s}`, { exact: true });
    await expect(page.getByRole("link", { name: new RegExp(`Consultation ${id}`) })).toHaveAttribute("aria-current", "page");
    await expect(input("Acquisition HT", supA)).toHaveValue("18000,00");
    await expect(input("Acquisition HT", supB)).toHaveValue("19000,00");
    await expect(head(supA)).toContainText("Moins-disant");
    await expect(head(supB)).not.toContainText("Moins-disant");
    await expect(table.getByRole("row", { name: /Écart au moins-disant/ })).toContainText(new RegExp(`\\+1${sp}000,00`));

    // Transport de 2 500 sur A : A = 20 500 > B = 19 000 → B devient moins-disant, écart A +1 500 (recalcul immédiat)
    await input("Transport", supA).fill("2500");
    await input("Transport", supA).press("Enter");
    await expect(head(supB)).toContainText("Moins-disant");
    await expect(head(supA)).not.toContainText("Moins-disant");
    await expect(table.getByRole("row", { name: /Écart au moins-disant/ })).toContainText(new RegExp(`\\+1${sp}500,00`));
    await expect(input("Transport", supA)).toHaveValue("2500,00"); // enregistré (brouillon effacé)

    // Enregistrement réel : persiste après rechargement
    await page.reload();
    await expect(input("Transport", supA)).toHaveValue("2500,00");
    await expect(head(supB)).toContainText("Moins-disant");

    // Montant invalide : refusé, rien d'enregistré
    await input("Options retenues", supB).fill("abc");
    await input("Options retenues", supB).press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Montant invalide" })).toBeVisible();
    await input("Options retenues", supB).press("Escape");
    await expect(input("Options retenues", supB)).toHaveValue("0,00");

    // Acquisition forcée sur B (21 000) puis retour au calcul des lignes
    await input("Acquisition HT", supB).fill("21000");
    await input("Acquisition HT", supB).press("Enter");
    await expect(head(supA)).toContainText("Moins-disant");
    const reset = page.getByRole("button", { name: "revenir au calcul" });
    await expect(reset).toHaveCount(1);
    await reset.click();
    await expect(input("Acquisition HT", supB)).toHaveValue("19000,00");
    await expect(reset).toHaveCount(0);
    await expect(head(supB)).toContainText("Moins-disant");
    await page.reload();
    await expect(input("Acquisition HT", supB)).toHaveValue("19000,00");

    // 4 dimensions (2026-12-11) : technique, commerciale, logistique, cycle de vie ; douane comptée dans le coût rendu
    for (const h of ["Technique", "Commerciale", "Logistique", "Cycle de vie"]) await expect(table.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
    await expect(table.getByRole("row", { name: /^Références/ })).toContainText("MON-100, PSE-200");
    await expect(table.getByRole("row", { name: /^Conformité/ })).toContainText("Non évaluée");
    // A = 18 000 + 2 500 transport + 1 000 douane = 21 500 > B 19 000 : écart +2 500
    await input("Douane", supA).fill("1000");
    await input("Douane", supA).press("Enter");
    await expect(table.getByRole("row", { name: /Écart au moins-disant/ })).toContainText(new RegExp(`\\+2${sp}500,00`));
    await expect(table.getByRole("row", { name: /Coût global 5 ans/ })).toContainText("Consommables ou maintenance non renseignés");
    await expect(table.getByRole("row", { name: /Coût global 5 ans/ })).toContainText("Meilleur coût global");

    // Profil lecture : comparatif visible, aucune cellule modifiable
    await login(page, "lecture@exemple.test");
    await page.goto(url);
    await expect(head(supB)).toContainText("Moins-disant");
    await expect(page.getByRole("table").locator("input")).toHaveCount(0);
  });
});
