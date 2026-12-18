import { expect, test, type Page } from "@playwright/test";
import { startFakeAnthropic, type FakeAnthropic } from "../fake-anthropic";
import { createOrg, login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001";
const FAKE_PORT = Number(process.env.E2E_FAKE_ANTHROPIC_PORT ?? 4599);
const pdf = (tag: string) => ({ name: `${tag}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.4\n% ${tag}\n`) });
const read = (o: Record<string, unknown>) => ({ content: [{ type: "text", text: JSON.stringify({
  numero: null, reference_commande: null, reference_fournisseur: null, date_document: null, date_echeance: null, emetteur: null, devise: null,
  montant_ht: null, montant_tva: null, montant_ttc: null, lignes: [], paiement: null, transport: null, elements_incertains: [], ...o }) }] });

async function setAi(page: Page, on: boolean) {
  await login(page, "admin@exemple.test");
  await page.goto("/settings/ai");
  await page.locator("input[name=data_consent]").setChecked(on);
  await page.locator("input[name=enabled]").setChecked(on);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await page.waitForLoadState("networkidle");
}

/** Pièces du dossier d'achat : dépôt → lecture → vérification → la facture, l'acheminement et le colisage alimentent les bonnes pages. */
test("pièces du dossier : facture et document transitaire lus, vérifiés, appliqués", async ({ page }) => {
  let fake: FakeAnthropic | null = null;
  try { fake = await startFakeAnthropic(FAKE_PORT); } catch { /* port occupé */ }
  test.skip(!fake, "faux serveur Anthropic indisponible");
  test.setTimeout(180_000);
  const id = uniq();
  const sup = `[FICTIF] Fourn. pièces ${id}`;
  try {
    await setAi(page, true);
    await createOrg(page, sup, "Fournisseur");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: PROJECT, exact: true }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await page.goto(`${page.url().split("?")[0]}?tab=achats`);
    await page.getByRole("button", { name: "Nouvelle demande d'achat" }).click();
    await page.selectOption("dialog[open] #f-purchaseOrder-supplier_org_id", { label: sup });
    await page.fill("dialog[open] #f-purchaseOrder-reference", `PJ-${id}`);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("link", { name: `Ouvrir la fiche de la commande PJ-${id}` }).click();
    await page.waitForURL(/\/purchases\/orders\/[0-9a-f-]{36}$/);
    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await page.fill("dialog[open] #f-poLine-designation", "[FICTIF] Câble de lumière 5mm 3m");
    await page.fill("dialog[open] #f-poLine-quantity", "2");
    await page.fill("dialog[open] #f-poLine-unit_price", "1680");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("button", { name: "Approuver", exact: true }).click();
    await expect(page.getByRole("button", { name: "Approuver", exact: true })).toHaveCount(0, { timeout: 15_000 });
    await page.getByRole("button", { name: "Marquer envoyée", exact: true }).click();
    await expect(page.getByRole("button", { name: "Marquer envoyée", exact: true })).toHaveCount(0, { timeout: 15_000 });

    const card = page.locator("#pieces");
    await expect(card.getByRole("heading", { name: "Pièces du dossier" })).toBeVisible();

    // Facture : lecture → rapprochement → facture brouillon dans Finances
    fake!.queue.push(read({ type_document: "facture", numero: `FA-${id}`, reference_commande: `PJ-${id}`, date_document: "03/12/2026", montant_ht: "3 360,00",
      montant_tva: "0", montant_ttc: "3 360,00", lignes: [{ reference: null, designation: "Câble de lumière 5 mm 3 m", quantite: "2", unite: null, prix_unitaire: "1 680,00", remise_pct: null, tva_pct: "0" }] }));
    await card.getByLabel("Type de pièce").selectOption({ label: "Facture fournisseur" });
    await card.locator("input[type=file]").setInputFiles(pdf(`facture-${id}`));
    await card.getByRole("button", { name: "Déposer" }).click();
    const inv = card.locator("li[data-podoc=facture]");
    await expect(card.getByRole("button", { name: "Déposer" })).toBeEnabled({ timeout: 30_000 }); // dépôt + lecture terminés
    await inv.getByRole("button", { name: "Vérifier et appliquer" }).click({ timeout: 30_000 });
    await expect(inv.getByText("Cohérent avec la commande.")).toBeVisible();
    await expect(inv.getByLabel("N° de facture")).toHaveValue(`FA-${id}`);
    await expect(inv.getByLabel("Date de facture")).toHaveValue("2026-12-03");
    await inv.getByRole("button", { name: "Créer la facture" }).click();
    await expect(inv.getByRole("link", { name: "Facture créée ›" })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#commande-factures").locator("..").getByRole("link", { name: `FA-${id}` })).toBeVisible();

    // Document transitaire : LTA, transitaire, poids, colis → étape 3
    fake!.queue.push(read({ type_document: "transport", numero: `176-${id}`, transport: { mode: "aerien", transitaire: "[FICTIF] Transit", numero_lta_bl: `176-${id}`,
      date_expedition: "2026-12-01", date_arrivee_prevue: "2026-12-05", date_arrivee: null, statut_douane: "en_douane", nombre_colis: "2", poids_brut_kg: "12,5",
      poids_taxable_kg: "18", volume_m3: null, colis: [{ numero: "1/2", dimensions_cm: "60x40x30", poids_kg: "7", contenu: "Câbles" }, { numero: "2/2", dimensions_cm: "40x30x20", poids_kg: "5,5", contenu: null }] } }));
    await card.getByLabel("Type de pièce").selectOption({ label: "Transport / transitaire (AWB, BL…)" });
    await card.locator("input[type=file]").setInputFiles(pdf(`lta-${id}`));
    await card.getByRole("button", { name: "Déposer" }).click();
    const tr = card.locator("li[data-podoc=transport]");
    await expect(card.getByRole("button", { name: "Déposer" })).toBeEnabled({ timeout: 30_000 });
    await tr.getByRole("button", { name: "Vérifier et appliquer" }).click({ timeout: 30_000 });
    await expect(tr.getByLabel("N° LTA / BL")).toHaveValue(`176-${id}`);
    await tr.getByRole("button", { name: "Mettre à jour l'acheminement" }).click();
    await expect(tr.getByText("Appliquée")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("packing-summary")).toContainText("2 colis");
    await expect(page.getByTestId("packing-summary")).toContainText("60x40x30");
    expect(fake!.requests.length).toBeGreaterThanOrEqual(2);
  } finally {
    await setAi(page, false).catch(() => undefined);
    await fake?.close();
  }
});
