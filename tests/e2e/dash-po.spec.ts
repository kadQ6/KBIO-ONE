import { expect, test } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed : cdp responsable

/** Dossier d'achat (2026-12-18) : une seule page, 7 étapes, un seul bouton vers l'étape en cours. */
test.describe("Fiche commande : dossier d'achat", () => {
  test("demande → approbation → envoi : tuiles, bandeau 7 étapes, bouton unique ; lecture sans paiements ni factures", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const sup = `[FICTIF] Fourn. commande ${id}`;
    await login(page, "cdp@exemple.test");
    await createOrg(page, sup, "Fournisseur");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: PROJECT, exact: true }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await page.goto(`${page.url().split("?")[0]}?tab=achats`);
    await page.getByRole("button", { name: "Nouvelle demande d'achat" }).click();
    await page.selectOption("dialog[open] #f-purchaseOrder-supplier_org_id", { label: sup });
    await page.fill("dialog[open] #f-purchaseOrder-reference", `PD-${id}`);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("link", { name: `Ouvrir la fiche de la commande PD-${id}` }).click();
    await page.waitForURL(/\/purchases\/orders\/[0-9a-f-]{36}$/);
    const sheet = page.url();

    await expect(page.getByRole("heading", { name: `Commande PD-${id}` })).toBeVisible();
    for (const label of ["Montant commandé HT", "Réception (valeur)", "Facturé HT (validé)", "Délai depuis la commande"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    const steps = page.getByRole("list", { name: "Dossier d'achat" });
    await expect(steps.getByRole("listitem")).toHaveCount(7);
    await expect(steps.locator("[aria-current=step]")).toContainText("Commander");
    await expect(page.getByRole("link", { name: "Finaliser et envoyer la commande" })).toBeVisible();
    for (const h of ["1. Commander", "2. Payer", "3. Acheminer", "4. Réceptionner", "5. Stocker", "6. Livrer sur site", "7. Remettre au parc"]) {
      await expect(page.getByRole("heading", { name: h })).toBeVisible();
    }

    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await page.fill("dialog[open] #f-poLine-designation", "[FICTIF] Pousse-seringue");
    await page.fill("dialog[open] #f-poLine-quantity", "4");
    await page.fill("dialog[open] #f-poLine-unit_price", "250");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    // Destination par ligne proposée dès la saisie
    await expect(page.getByLabel("Site de destination")).toHaveCount(1);

    // Direction : approbation puis envoi depuis la fiche → étape courante = paiement
    await login(page, "direction@exemple.test");
    await page.goto(sheet);
    await page.getByRole("button", { name: "Approuver", exact: true }).click();
    await expect(page.getByRole("button", { name: "Approuver", exact: true })).toHaveCount(0, { timeout: 15_000 });
    await page.getByRole("button", { name: "Marquer envoyée", exact: true }).click();
    await expect(steps.locator("[aria-current=step]")).toContainText("Payer", { timeout: 15_000 });
    await expect(page.getByRole("link", { name: "Enregistrer le paiement" })).toBeVisible();
    await expect(page.getByText(/^Payé : 0/)).toBeVisible();

    // Lecture : dossier visible, paiements et factures réservés aux profils finances
    await login(page, "lecture@exemple.test");
    await page.goto(sheet);
    await expect(page.getByText("visible des profils finances")).toBeVisible();
    await expect(page.getByText("Paiements visibles par les profils finances uniquement.")).toBeVisible();
    await expect(steps.getByRole("listitem")).toHaveCount(6);
    await expect(steps.locator("[aria-current=step]")).toContainText("Acheminer");
    await expect(page.getByRole("heading", { name: "Factures rattachées" })).toHaveCount(0);
  });
});
