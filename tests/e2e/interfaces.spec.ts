import { expect, test, type Page } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const ENTITY = "DEMO-FR — [FICTIF] Démo Ingénierie France";
const iso = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
async function submit(page: Page) {
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

test.describe("interfaces métier", () => {
  test("planning : projet, jalon dépassé et jalon à venir sur la frise ; onglet planning du projet", async ({ page }) => {
    const id = uniq();
    await login(page, "cdp@exemple.test");
    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: "Nouveau projet" }).click();
    await page.fill("#f-project-title", `[FICTIF] Planning ${id}`);
    await page.selectOption("#f-project-legal_entity_id", { label: ENTITY });
    await page.selectOption("#f-project-project_type", "installation");
    await submit(page);
    await page.getByRole("link", { name: new RegExp(`Planning ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Planning ${id}` })).toBeVisible();
    const url = page.url().split("?")[0]!;
    await page.goto(`${url}?tab=planning`);
    for (const [title, due] of [[`Jalon passé ${id}`, iso(-5)], [`Jalon futur ${id}`, iso(20)]] as const) {
      await page.getByRole("button", { name: "Nouveau jalon" }).click();
      await page.fill("dialog[open] #f-milestone-title", title);
      await page.fill("dialog[open] #f-milestone-due_date", due);
      await submit(page);
    }
    await expect(page.getByText(/dépassé de 5 j/).first()).toBeVisible();
    await page.goto("/projects/planning?zoom=semaine");
    await expect(page.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: `[FICTIF] Planning ${id}` })).toBeVisible();
    await expect(page.getByRole("link", { name: `Jalon futur ${id}` })).toBeVisible();
  });

  test("achats : tableau tous projets, cellule modifiée au clavier, commande approuvée figée", async ({ page }) => {
    const id = uniq();
    const sup = `[FICTIF] Fournisseur grille ${id}`;
    await login(page, "cdp@exemple.test");
    await createOrg(page, sup, "Fournisseur");
    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: "Nouveau projet" }).click();
    await page.fill("#f-project-title", `[FICTIF] Achats ${id}`);
    await page.selectOption("#f-project-legal_entity_id", { label: ENTITY });
    await page.selectOption("#f-project-project_type", "vente");
    await submit(page);
    await page.getByRole("link", { name: new RegExp(`Achats ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Achats ${id}` })).toBeVisible();
    const achatsUrl = `${page.url().split("?")[0]}?tab=achats`;
    await page.goto(achatsUrl);
    await page.getByRole("button", { name: "Nouvelle demande d'achat" }).click();
    await page.selectOption("dialog[open] #f-purchaseOrder-supplier_org_id", { label: sup });
    await page.fill("dialog[open] #f-purchaseOrder-reference", `PG-${id}`);
    await page.fill("dialog[open] #f-purchaseOrder-currency", "EUR");
    await submit(page);
    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await page.fill("dialog[open] #f-poLine-designation", "Aspirateur de mucosités");
    await page.fill("dialog[open] #f-poLine-quantity", "2");
    await page.fill("dialog[open] #f-poLine-unit_price", "150");
    await submit(page);

    await page.goto(`/purchases?view=commandes&q=PG-${id}`);
    const row = page.getByRole("row").filter({ hasText: "Aspirateur de mucosités" });
    await expect(row).toContainText(/300,00/);
    await row.getByRole("button", { name: /^Qté/ }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("4");
    await page.keyboard.press("Enter");
    await expect(row).toContainText(/600,00/);

    // La direction approuve : la ligne n'est plus modifiable
    await login(page, "direction@exemple.test");
    await page.goto(achatsUrl);
    await page.getByRole("button", { name: "Approuver", exact: true }).first().click();
    await page.waitForLoadState("networkidle");
    await page.goto(`/purchases?view=commandes&q=PG-${id}`);
    const locked = page.getByRole("row").filter({ hasText: "Aspirateur de mucosités" });
    await expect(locked).toContainText(/600,00/);
    await expect(locked.getByRole("button", { name: /^Qté/ })).toHaveCount(0);
    // Audit 2026-12-06 : les factures fournisseurs ne sont plus dupliquées dans Achats ; lien vers Finances › Facturation
    await expect(page.getByText("Taux EUR/DJF du jour")).toBeVisible();
    await page.getByRole("link", { name: "Factures fournisseurs et paiements (Finances)" }).click();
    await expect(page).toHaveURL(/\/finance\?view=fournisseurs/);
    const exp = await page.request.get(`/purchases/export?q=PG-${id}`);
    expect(exp.status()).toBe(200);
    expect(exp.headers()["content-type"]).toContain("spreadsheetml");
  });

  test("direction : indicateurs, graphique facturé/encaissé et santé des projets", async ({ page }) => {
    test.setTimeout(120_000);
    // Données propres au test (base vierge en CI) : projet + facture client validée
    const id = uniq();
    const client = `[FICTIF] Hôpital direction ${id}`;
    await login(page, "admin@exemple.test");
    await createOrg(page, client, "Hôpital");
    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: "Nouveau projet" }).click();
    await page.fill("#f-project-title", `[FICTIF] Direction ${id}`);
    await page.selectOption("#f-project-legal_entity_id", { label: ENTITY });
    await page.selectOption("#f-project-project_type", "vente");
    await page.selectOption("#f-project-client_org_id", { label: client });
    await submit(page);
    await page.getByRole("link", { name: new RegExp(`Direction ${id}`) }).click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Direction ${id}` })).toBeVisible();
    await page.goto(`${page.url().split("?")[0]}?tab=finances`);
    await page.getByRole("button", { name: "Nouvelle facture client" }).click();
    await page.selectOption("dialog[open] #f-invoice-org_id", { label: client });
    await page.fill("dialog[open] #f-invoice-number", `FD-${id}`);
    await page.fill("dialog[open] #f-invoice-issue_date", iso(-3));
    await page.fill("dialog[open] #f-invoice-due_date", iso(27));
    await page.fill("dialog[open] #f-invoice-amount_ht", "1000");
    await page.fill("dialog[open] #f-invoice-tax_amount", "200");
    await submit(page);
    const row = page.getByRole("row").filter({ hasText: `FD-${id}` });
    await row.getByRole("button", { name: "Valider", exact: true }).click();
    await expect(row.getByText("Validée")).toBeVisible();

    await login(page, "direction@exemple.test");
    await page.goto("/finance?view=tresorerie&ccy=EUR");
    await expect(page.getByRole("region", { name: "Indicateurs direction" })).toBeVisible();
    await expect(page.getByText(/Facturé et encaissé par mois/)).toBeVisible();
    await expect(page.getByText("Encaissements attendus")).toBeVisible();
    // Audit 2026-12-06 : marge et santé des projets dans Finances › Rentabilité
    await page.goto("/finance?view=synthese&ccy=EUR");
    await expect(page.getByRole("columnheader", { name: "Santé" })).toBeVisible();
    await expect(page.getByText("Marge brute")).toBeVisible();
  });
});
