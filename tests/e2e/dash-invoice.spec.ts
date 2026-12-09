import { expect, test } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed
const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe("Fiche facture : tableau de bord", () => {
  test("brouillon → validée échue : tuiles, à faire maintenant (validation puis relance), cycle de la facture", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const client = `[FICTIF] Client facture ${id}`;
    await login(page, "cdp@exemple.test");
    await createOrg(page, client, "Hôpital");
    await login(page, "finance@exemple.test");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: PROJECT, exact: true }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await page.goto(`${page.url().split("?")[0]}?tab=finances`);
    await page.getByRole("button", { name: "Nouvelle facture client" }).click();
    await page.selectOption("dialog[open] #f-invoice-org_id", { label: client });
    await page.fill("dialog[open] #f-invoice-number", `FD-${id}`);
    await page.fill("dialog[open] #f-invoice-issue_date", iso(-20));
    await page.fill("dialog[open] #f-invoice-due_date", iso(-5));
    await page.fill("dialog[open] #f-invoice-amount_ht", "1000");
    await page.fill("dialog[open] #f-invoice-tax_amount", "200");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("row").filter({ hasText: `FD-${id}` }).getByRole("link", { name: /Détail/ }).click();
    await page.waitForURL(/\/finance\/invoices\/[0-9a-f-]{36}$/);

    for (const label of ["Montant TTC", "Encaissé", "Reste dû TTC", "Échéance"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    const focus = page.locator("#facture-a-faire");
    await expect(focus.getByText("Valider la facture")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Cycle de la facture (1/4)" })).toBeVisible();

    await page.getByRole("button", { name: "Valider", exact: true }).click();
    await expect(focus.getByText(/^Relancer le client/)).toBeVisible({ timeout: 15_000 });
    await focus.getByText("Brouillon de relance", { exact: true }).click();
    await expect(focus.getByRole("textbox", { name: "Brouillon de relance" })).toHaveValue(new RegExp(`FD-${id}|FA-`));
    await expect(page.getByRole("heading", { name: "Cycle de la facture (2/4)" })).toBeVisible();
    await expect(page.getByText("en retard de 5 j").first()).toBeVisible();
  });
});
