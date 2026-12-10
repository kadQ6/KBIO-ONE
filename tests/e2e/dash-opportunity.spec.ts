import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { login, uniq } from "./helpers";

const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe("Fiche opportunité : tableau de bord", () => {
  test("cdp : tuiles, montant pondéré, à faire maintenant (échéance, action en retard), dossier", async ({ page }) => {
    test.setTimeout(90_000);
    const id = uniq();
    await login(page, "cdp@exemple.test");
    await page.goto("/business?view=pipeline");
    await page.getByRole("button", { name: "Nouvelle opportunité" }).click();
    await page.fill("#f-opportunity-title", `[FICTIF] Tableau opp ${id}`);
    await page.selectOption("#f-opportunity-legal_entity_id", { label: "DEMO-FR — [FICTIF] Démo Ingénierie France" });
    await page.fill("#f-opportunity-currency", "EUR");
    await page.fill("#f-opportunity-estimated_amount", "100000");
    await page.fill("#f-opportunity-probability", "40");
    await page.fill("#f-opportunity-deadline", iso(3));
    await page.fill("#f-opportunity-next_action", `[FICTIF] Appeler le client ${id}`);
    await page.fill("#f-opportunity-next_action_date", iso(-2));
    await page.locator("dialog[open] button[type=submit]").click();
    await page.getByRole("link", { name: new RegExp(`Tableau opp ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Tableau opp ${id}` })).toBeVisible();

    for (const label of ["Étape commerciale", "Montant pondéré", "Échéance de remise", "Réponses fournisseurs"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(page.getByText(/^40\s000\s€$/)).toBeVisible();
    const focus = page.locator("#opportunite-a-faire");
    await expect(focus.getByRole("heading", { name: "À faire maintenant" })).toBeVisible();
    await expect(focus.getByText(/Date limite de remise le/)).toBeVisible();
    await expect(focus.getByText(`[FICTIF] Appeler le client ${id}`)).toBeVisible();
    expect(await focus.locator("ol > li").count()).toBeLessThanOrEqual(5);
    await expect(page.locator("#opportunite-dossier").getByRole("heading", { name: "Dossier (1/6)" })).toBeVisible();
    await expect(page.getByText("Aucun fournisseur consulté.")).toBeVisible();
    // La fiche détaillée reste affichée sous le tableau de bord
    await expect(page.locator("#opportunite-fiche")).toBeVisible();
    // Nettoyage : archivage, pour ne pas évincer les échéances des recettes suivantes dans « Aujourd'hui » (liste bornée)
    const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    await sql`UPDATE opportunities SET archived_at = now() WHERE title = ${`[FICTIF] Tableau opp ${id}`}`.finally(() => sql.end());
  });
});
