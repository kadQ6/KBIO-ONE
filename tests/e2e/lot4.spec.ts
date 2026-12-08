import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed : cdp responsable, tech membre

test.describe("recette 4 — biomédical et terrain (lot 4)", () => {
  test("import parc → saisie terrain hors ligne → synchro unique → validation → PV → autorisation bloquée puis accordée", async ({ page, context }) => {
    test.setTimeout(180_000);
    const id = uniq();
    const serial = `FICTIF-${id}`;
    page.on("dialog", (d) => void d.accept());

    // 1. Chef de projet : import CSV d'un parc rattaché au projet
    await login(page, "cdp@exemple.test");
    await page.goto("/biomedical?view=parc");
    await page.getByRole("button", { name: "Importer un parc (XLSX/CSV)" }).click();
    const csv = `Désignation;Fabricant;Modèle;N° de série;État\n[FICTIF] Défibrillateur ${id};[FICTIF] FabriDémo;DF-1;${serial};En service\n[FICTIF] Défibrillateur ${id};[FICTIF] FabriDémo;DF-1;${serial};En service\n`;
    await page.locator("dialog[open] input[type=file]").setInputFiles({ name: `parc-${id}.csv`, mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
    await page.getByRole("button", { name: "Analyser le fichier" }).click();
    await expect(page.getByText("Aperçu (2 équipement(s) détecté(s))")).toBeVisible();
    const projectSelect = page.locator("dialog[open] label", { hasText: "Projet" }).locator("select");
    const projectValue = await projectSelect.locator("option", { hasText: PROJECT }).getAttribute("value");
    await projectSelect.selectOption(projectValue!);
    await page.locator("dialog[open] form button[type=submit]").click();
    await expect(page.getByRole("status").filter({ hasText: "1 équipement(s) créé(s), 1 doublon(s) ignoré(s)" })).toBeVisible();

    await page.goto(`/biomedical?view=parc&q=${serial}`);
    const code = (await page.getByRole("link", { name: /^EQ-\d{6}$/ }).first().textContent())!.trim();
    expect(code).toMatch(/^EQ-\d{6}$/);

    // 2. Technicien : page terrain mise en cache, puis saisie hors ligne
    await login(page, "tech@exemple.test");
    await page.goto("/field");
    await expect(page.getByText("Disponible hors ligne sur cet appareil")).toBeVisible({ timeout: 30_000 });
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByText("Hors ligne", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Nouvelle intervention" }).click();
    const opt = await page.locator("#fd-project option", { hasText: PROJECT }).getAttribute("value");
    await page.selectOption("#fd-project", opt!);
    await page.fill("#fd-title", `[FICTIF] Contrôle ${id}`);
    await page.getByLabel("Qualification / contrôle").check();
    await page.fill("#fd-code", code);
    await page.keyboard.press("Enter");
    await page.fill("#fd-work", "[FICTIF] Contrôle de sécurité électrique.");
    await page.locator("section, div").filter({ has: page.getByRole("heading", { name: "Réserves", exact: true }) }).last().getByRole("button", { name: "Ajouter" }).click();
    await page.getByLabel("Intitulé de la réserve").fill(`[FICTIF] Câble secteur endommagé ${id}`);
    await page.getByLabel("Réserve bloquante", { exact: false }).last().check();
    await page.selectOption("#fd-result", "conforme_reserves");
    await page.check("#fd-finished");
    // signature à la souris
    await page.getByLabel("Nom du signataire").fill("[FICTIF] Client Démo");
    const box = (await page.getByRole("img", { name: "Zone de signature" }).boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 30); await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 80, { steps: 8 }); await page.mouse.move(box.x + 200, box.y + 40, { steps: 8 }); await page.mouse.up();
    await page.getByRole("button", { name: "Signer" }).click();
    await expect(page.getByText("[FICTIF] Client Démo · Client")).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer le brouillon sur l'appareil" }).click();
    await expect(page.getByText("Brouillons sur cet appareil (1)")).toBeVisible();

    // 3. Retour réseau : synchronisation → une seule intervention
    await context.setOffline(false);
    await page.reload();
    await expect(page.getByText("Brouillons sur cet appareil (1)")).toBeVisible();
    await page.getByRole("button", { name: "Synchroniser" }).click();
    await expect(page.getByText(/INT-\d{4}-\d{5} synchronisée\./)).toBeVisible();
    await expect(page.getByText("Brouillons sur cet appareil (0)")).toBeVisible();
    await page.goto(`/search?q=${encodeURIComponent(`Contrôle ${id}`)}`);
    await expect(page.getByRole("link", { name: new RegExp(`Contrôle ${id}`) })).toHaveCount(1);
    await page.getByRole("link", { name: new RegExp(`Contrôle ${id}`) }).click();
    await page.waitForURL(/\/biomedical\/interventions\//);
    const itvUrl = page.url();
    await expect(page.getByRole("button", { name: "Valider (qualité)" })).toHaveCount(0); // technicien : pas de validation
    await page.goto("/finance");
    await expect(page.getByRole("heading", { name: "Finances" })).toHaveCount(0);

    // 4. Chef de projet : validation qualité, PV, autorisation
    await login(page, "cdp@exemple.test");
    await page.goto(itvUrl);
    await page.getByRole("button", { name: "Valider (qualité)" }).click();
    await expect(page.getByText(/Intervention validée : contenu figé/)).toBeVisible();
    await page.getByRole("button", { name: "Générer le PV (PDF)" }).click();
    const pv = page.getByRole("link", { name: /Télécharger le PV n° 1/ });
    await expect(pv).toBeVisible();
    const res = await page.request.get((await pv.getAttribute("href"))!);
    expect(res.status()).toBe(200);
    expect((await res.body()).subarray(0, 4).toString()).toBe("%PDF");

    await page.getByRole("button", { name: "Décider de l'exploitation" }).click();
    await page.locator("dialog[open] label", { hasText: "Signataire client" }).locator("input").fill("[FICTIF] Dr Démo");
    await page.getByRole("button", { name: "Autoriser l'exploitation" }).click();
    await expect(page.getByText("Autorisation impossible : réserve bloquante ouverte (intervention ou équipement).")).toBeVisible();
    await page.keyboard.press("Escape");

    // Levée de la réserve avec preuve, puis autorisation
    await page.getByRole("button", { name: `[FICTIF] Câble secteur endommagé ${id}` }).click();
    await page.selectOption("dialog[open] #f-reservation-status", "levee");
    await page.fill("dialog[open] #f-reservation-lift_evidence", "[FICTIF] Câble remplacé, contrôle refait.");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("button", { name: "Décider de l'exploitation" }).click();
    await page.locator("dialog[open] label", { hasText: "Signataire client" }).locator("input").fill("[FICTIF] Dr Démo");
    await page.getByRole("button", { name: "Autoriser l'exploitation" }).click();
    await expect(page.getByText("Exploitation autorisée").first()).toBeVisible();

    // Réserve rouverte après l'autorisation ⇒ autorisation suspendue automatiquement, signalée dans Aujourd'hui
    await page.getByRole("button", { name: `[FICTIF] Câble secteur endommagé ${id}` }).click();
    await page.selectOption("dialog[open] #f-reservation-status", "ouverte");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.goto(itvUrl);
    await expect(page.getByText(/Autorisation d'exploitation suspendue automatiquement/)).toBeVisible();
    await expect(page.getByText("Suspendue (réserve bloquante)").first()).toBeVisible();
    await page.goto("/today?vue=tout");
    await expect(page.getByRole("link", { name: new RegExp(`Contrôle ${id}`) })).toBeVisible();

    // 5. Lecture : consultation sans écriture
    await login(page, "lecture@exemple.test");
    await page.goto(itvUrl);
    await expect(page.getByRole("heading", { name: `[FICTIF] Contrôle ${id}` })).toBeVisible();
    await expect(page.getByRole("button", { name: "Générer le PV (PDF)" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Décider de l'exploitation" })).toHaveCount(0);
    await page.goto("/biomedical?view=parc");
    await expect(page.getByRole("button", { name: "Nouvel équipement" })).toHaveCount(0);
  });
});
