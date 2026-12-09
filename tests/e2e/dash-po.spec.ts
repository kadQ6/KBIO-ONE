import { expect, test } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed : cdp responsable

test.describe("Fiche commande : tableau de bord", () => {
  test("demande → approbation : tuiles, à faire maintenant, flux d'achat ; lecture sans montants facturés", async ({ page }) => {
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
    const focus = page.locator("#commande-a-faire");
    await expect(focus.getByText("Ajouter les lignes de la demande")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Flux d'achat (0/5)" })).toBeVisible();

    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await page.fill("dialog[open] #f-poLine-designation", "[FICTIF] Pousse-seringue");
    await page.fill("dialog[open] #f-poLine-quantity", "4");
    await page.fill("dialog[open] #f-poLine-unit_price", "250");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(focus.getByText("Demande à approuver")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Flux d'achat (1/5)" })).toBeVisible();
    await expect(page.locator("#commande-flux").getByText("0 / 4")).toBeVisible();

    // Direction : approbation depuis la fiche → prochaine étape = envoi
    await login(page, "direction@exemple.test");
    await page.goto(sheet);
    await page.getByRole("button", { name: "Approuver", exact: true }).click();
    await expect(focus.getByText("Envoyer la commande au fournisseur")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Flux d'achat (2/5)" })).toBeVisible();

    // Lecture : fiche visible, montants facturés réservés aux profils finances
    await login(page, "lecture@exemple.test");
    await page.goto(sheet);
    await expect(page.getByText("visible des profils finances")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Flux d'achat (2/4)" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Factures rattachées" })).toHaveCount(0);
  });
});
