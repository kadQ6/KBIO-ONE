import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed (DJF)
// PNG 1×1 valide (signature binaire vérifiée côté serveur)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const iso = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe("Fiche note de frais : tableau de bord", () => {
  test("soumise sans personne → approuvée → remboursée ; TVA suivie ; technicien sans accès", async ({ page }) => {
    test.setTimeout(120_000);
    page.on("dialog", (d) => void d.accept());
    const label = `[FICTIF] Taxi aéroport ${uniq()}`;
    await login(page, "finance@exemple.test");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: PROJECT, exact: true }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await page.goto(`${page.url().split("?")[0]}?tab=finances`);
    await page.getByRole("button", { name: "Nouvelle note de frais" }).click();
    await page.fill("dialog[open] #f-expense-spent_on", iso(-40));
    await page.fill("dialog[open] #f-expense-label", label);
    await page.fill("dialog[open] #f-expense-amount_ttc", "12000");
    await page.fill("dialog[open] #f-expense-tax_amount", "2000");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);

    // Depuis l'onglet Finances du projet : lien vers la fiche
    await page.getByRole("link", { name: `Ouvrir la fiche de la note de frais ${label}` }).click();
    await page.waitForURL(/\/finance\/expenses\/[0-9a-f-]{36}$/);
    const sheet = page.url();
    for (const tile of ["Montant TTC", "TVA récupérable", "Remboursement", "Notes de la personne (12 mois)"]) await expect(page.getByText(tile, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/^10.000.DJF HT \+ 2.000.DJF de TVA$/)).toBeVisible();
    await expect(page.getByText("Suivie une fois la note approuvée")).toBeVisible();
    await expect(page.getByText("En attente depuis 40 j")).toBeVisible();
    const focus = page.locator("#note-a-faire");
    await expect(focus).toContainText("Indiquer qui a engagé la dépense");
    await expect(focus).toContainText(/Approuver ou rejeter la note/);
    await expect(page.locator("#note-cycle")).toContainText("Cycle de la note (1/6)");

    // Justificatif (2026-12-11) : à joindre, puis photo jointe → aperçu, téléchargement, étape cochée
    await expect(focus).toContainText("Joindre le justificatif");
    await expect(page.getByText("Aucun justificatif joint.")).toBeVisible();
    await page.locator("#note-justificatif ~ div input[type=file]").setInputFiles({ name: "ticket-taxi.png", mimeType: "image/png", buffer: PNG });
    await page.getByRole("button", { name: "Joindre le justificatif" }).click();
    await expect(page.getByRole("img", { name: "Aperçu du justificatif ticket-taxi.png" })).toBeVisible();
    await expect(page.getByRole("link", { name: "ticket-taxi.png", exact: true })).toHaveAttribute("href", /^\/documents\/[0-9a-f-]{36}$/);
    await expect(focus).not.toContainText("Joindre le justificatif");
    await expect(page.locator("#note-cycle")).toContainText("Cycle de la note (2/6)");
    // Un fichier qui n'est ni PDF ni image est refusé
    await page.locator("#note-justificatif ~ div input[type=file]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("pas un justificatif") });
    await page.getByRole("button", { name: "Remplacer le justificatif" }).click();
    await expect(page.getByText("Fichier refusé : PDF ou photo (JPEG, PNG, WebP) attendu.")).toBeVisible();

    // Approbation depuis la fiche → à rembourser, TVA en retard à déclarer (dépense de plus d'un mois)
    await page.getByRole("button", { name: "Approuver" }).click();
    await expect(focus).toContainText(/Rembourser 12.000/);
    await expect(focus).toContainText(/Déclarer la TVA de la note/);
    await expect(page.getByText("En retard : à déclarer")).toBeVisible();

    // TVA déclarée depuis la fiche, puis remboursement
    await page.getByRole("button", { name: "Mettre à jour" }).click();
    await page.locator("dialog[open] select").first().selectOption("declaree");
    await page.locator("dialog[open] input[type=month]").fill(iso().slice(0, 7));
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.getByText(`Déclarée en ${iso().slice(0, 7)}`)).toBeVisible();
    await page.getByRole("button", { name: "Marquer remboursée" }).click();
    await expect(page.getByText("Remboursée en 40 j")).toBeVisible();
    await expect(focus).not.toContainText("Rembourser");
    await expect(page.locator("#note-cycle")).toContainText("Cycle de la note (4/6)");

    // La liste TVA renvoie vers la fiche
    await page.goto("/finance?view=tva&source=note&status=all");
    await page.getByRole("row").filter({ hasText: label }).getByRole("link").first().click();
    await page.waitForURL(sheet);

    // Technicien : pas d'accès aux finances
    await login(page, "tech@exemple.test");
    await page.goto(sheet);
    await expect(page.getByText(label)).toHaveCount(0);
  });
});
