import { expect, test } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed
const iso = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe("Finances › TVA récupérable : tableau de bord et gestion groupée", () => {
  test("tuiles, TVA en retard à déclarer ; sélection → déclarée sur une période → récupérée ; filtres statut et période", async ({ page }) => {
    test.setTimeout(150_000);
    const id = uniq();
    const sup = `[FICTIF] Fourn. TVA ${id}`;
    const period = iso().slice(0, 7);
    await login(page, "admin@exemple.test");
    await createOrg(page, sup, "Fournisseur");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: PROJECT, exact: true }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    const finances = `${page.url().split("?")[0]}?tab=finances`;
    for (const n of [`TV1-${id}`, `TV2-${id}`]) {
      await page.goto(finances);
      await page.getByRole("button", { name: "Nouvelle facture fournisseur" }).click();
      await page.selectOption("dialog[open] #f-invoice-org_id", { label: sup });
      await page.fill("dialog[open] #f-invoice-number", n);
      await page.fill("dialog[open] #f-invoice-issue_date", iso(-45));
      await page.fill("dialog[open] #f-invoice-amount_ht", "1000");
      await page.fill("dialog[open] #f-invoice-tax_amount", "200");
      await page.locator("dialog[open] button[type=submit]").click();
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      const row = page.getByRole("row").filter({ hasText: n });
      await row.getByRole("button", { name: "Valider", exact: true }).click();
      await expect(row.getByText("Validée")).toBeVisible();
    }

    await page.goto("/finance?view=tva");
    for (const label of ["TVA restant à récupérer", "Déclarée, non remboursée", "Récupérée (12 mois)", "Part récupérée"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(page.locator("#tva-a-faire").getByText(/TVA en retard à déclarer/)).toBeVisible();

    // Sélection des deux factures → déclarées sur la période courante
    const bar = page.locator("#tva-groupe");
    for (const n of [`TV1-${id}`, `TV2-${id}`]) await page.getByLabel(`Sélectionner la pièce ${n}`).check();
    await expect(bar.getByText("2 sélectionnée(s)")).toBeVisible();
    await bar.getByLabel("Nouveau statut").selectOption("declaree");
    await bar.locator("input[type=month]").fill(period);
    await bar.getByRole("button", { name: "Appliquer à 2 pièce(s)" }).click();
    for (const n of [`TV1-${id}`, `TV2-${id}`]) await expect(page.getByRole("row").filter({ hasText: n })).toContainText(`Déclarée en ${period}`);

    // Filtre statut + période, puis remboursement reçu
    await page.goto(`/finance?view=tva&status=declaree&period=${period}`);
    for (const n of [`TV1-${id}`, `TV2-${id}`]) await page.getByLabel(`Sélectionner la pièce ${n}`).check();
    await bar.getByLabel("Nouveau statut").selectOption("recuperee");
    await bar.locator("input[type=date]").fill(iso());
    await bar.getByRole("button", { name: "Appliquer à 2 pièce(s)" }).click();
    await expect(page.getByRole("row").filter({ hasText: `TV1-${id}` })).toHaveCount(0);
    await page.goto(`/finance?view=tva&status=recuperee&period=${period}`);
    for (const n of [`TV1-${id}`, `TV2-${id}`]) await expect(page.getByRole("row").filter({ hasText: n })).toContainText("Récupérée");
    await expect(page.locator("#tva-periodes").getByRole("link", { name: new RegExp(period) }).first()).toBeVisible();
  });

  test("direction (lecture finances) : rubrique visible sans cases ni actions groupées", async ({ page }) => {
    await login(page, "direction@exemple.test");
    await page.goto("/finance?view=tva&status=all");
    await expect(page.getByText("TVA restant à récupérer", { exact: true })).toBeVisible();
    await expect(page.locator("#tva-groupe")).toHaveCount(0);
  });
});

test("TVA d'une commande non encore facturée : remontée dans « TVA pas encore récupérable »", async ({ page }) => {
  test.setTimeout(120_000);
  const id = uniq();
  const sup = `[FICTIF] Fourn. TVA commande ${id}`;
  await login(page, "admin@exemple.test");
  await createOrg(page, sup, "Fournisseur");
  await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
  await page.getByRole("link", { name: PROJECT, exact: true }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  await page.goto(`${page.url().split("?")[0]}?tab=achats`);
  await page.getByRole("button", { name: "Nouvelle demande d'achat" }).click();
  await page.selectOption("dialog[open] #f-purchaseOrder-supplier_org_id", { label: sup });
  await page.fill("dialog[open] #f-purchaseOrder-reference", `PT-${id}`);
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.getByRole("link", { name: `Ouvrir la fiche de la commande PT-${id}` }).click();
  await page.waitForURL(/\/purchases\/orders\//);
  await page.getByRole("button", { name: "Ajouter une ligne" }).click();
  await page.fill("dialog[open] #f-poLine-designation", "[FICTIF] Vidéo-endoscope");
  await page.fill("dialog[open] #f-poLine-quantity", "1");
  await page.fill("dialog[open] #f-poLine-unit_price", "1000");
  await page.fill("dialog[open] #f-poLine-tax_pct", "20");
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.getByRole("button", { name: "Approuver", exact: true }).click();
  // Dossier d'achat (2026-12-18) : approuvée → bouton Approuver retiré, bouton d'envoi proposé
  await expect(page.getByRole("button", { name: "Approuver", exact: true })).toHaveCount(0, { timeout: 15_000 });

  await page.goto("/finance?view=tva");
  const up = page.locator("#tva-amont");
  await expect(up.getByRole("heading", { name: "TVA pas encore récupérable" })).toBeVisible();
  await expect(up.getByRole("listitem").filter({ hasText: `PT-${id}` })).toContainText(/200/);
});

test("TVA des notes de frais : soumise en amont, approuvée → suivie, filtrée et déclarée", async ({ page }) => {
  test.setTimeout(120_000);
  const label = `[FICTIF] Hôtel mission ${uniq()}`;
  const period = iso().slice(0, 7);
  await login(page, "finance@exemple.test");
  await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
  await page.getByRole("link", { name: PROJECT, exact: true }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  const finances = `${page.url().split("?")[0]}?tab=finances`;
  await page.goto(finances);
  await page.getByRole("button", { name: "Nouvelle note de frais" }).click();
  await page.fill("dialog[open] #f-expense-spent_on", iso(-3));
  await page.fill("dialog[open] #f-expense-label", label);
  await page.fill("dialog[open] #f-expense-amount_ttc", "24000");
  await page.fill("dialog[open] #f-expense-tax_amount", "4000");
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  // Soumise : TVA signalée en amont, pas encore dans le suivi
  await page.goto("/finance?view=tva&source=note&status=all");
  await expect(page.locator("#tva-amont")).toContainText(label);
  await expect(page.getByRole("row").filter({ hasText: label })).toHaveCount(0);

  // Approuvée : entre dans le suivi (filtre Notes de frais), puis déclarée par la sélection groupée
  await page.goto(finances);
  await page.getByRole("row").filter({ hasText: label }).getByRole("button", { name: "Approuver" }).click();
  await expect(page.getByRole("row").filter({ hasText: label })).toContainText("Approuvée");
  await page.goto("/finance?view=tva&source=note");
  const row = page.getByRole("row").filter({ hasText: label });
  await expect(row).toContainText("Note de frais");
  await expect(row).toContainText(/4[\s  ]000/);
  await page.getByLabel(`Sélectionner la pièce ${label}`).check();
  const bar = page.locator("#tva-groupe");
  await bar.getByLabel("Nouveau statut").selectOption("declaree");
  await bar.locator("input[type=month]").fill(period);
  await bar.getByRole("button", { name: "Appliquer à 1 pièce(s)" }).click();
  await expect(row).toContainText(`Déclarée en ${period}`);
  // Les factures fournisseur seules n'affichent pas la note
  await page.goto("/finance?view=tva&source=facture&status=all");
  await expect(page.getByRole("row").filter({ hasText: label })).toHaveCount(0);
});
