import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed : cdp responsable, tech membre
const iso = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test.describe("GMAO par projet", () => {
  test("base → équipement → demande à l'arrêt → OT/intervention → résolution → planning → budget ; lecture seule", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const name = `[FICTIF] Échographe ${id}`;
    page.on("dialog", (d) => void d.accept());
    await login(page, "cdp@exemple.test");

    // Bases GMAO → base du projet
    await page.goto("/biomedical?view=bases");
    await page.getByRole("link", { name: new RegExp(PROJECT) }).first().click();
    await expect(page.getByRole("heading", { name: `GMAO — ${PROJECT}` })).toBeVisible();
    const base = page.url().split("?")[0]!;

    // Parc : nouvel équipement rattaché à la base
    await page.goto(`${base}?tab=parc`);
    await page.getByRole("button", { name: "Nouvel équipement" }).click();
    await page.fill("dialog[open] #f-equipment-designation", name);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.goto(`${base}?tab=parc&q=${id}`);
    await expect(page.getByRole("link", { name: new RegExp(`Échographe ${id}`) })).toBeVisible();

    // Demande urgente, équipement à l'arrêt → équipement en panne
    await page.goto(`${base}?tab=demandes`);
    await page.getByRole("button", { name: "Nouvelle demande" }).click();
    await page.fill("dialog[open] #f-workOrder-title", `[FICTIF] Sonde HS ${id}`);
    const opt = await page.locator("dialog[open] #f-workOrder-equipment_id option", { hasText: `Échographe ${id}` }).getAttribute("value");
    await page.selectOption("dialog[open] #f-workOrder-equipment_id", opt!);
    await page.selectOption("dialog[open] #f-workOrder-priority", "urgente");
    await page.locator("dialog[open] input[name=equipment_down]").check();
    await page.fill("dialog[open] #f-workOrder-requested_by", "[FICTIF] Service imagerie");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    const row = page.getByRole("row").filter({ hasText: `Sonde HS ${id}` });
    await expect(row.getByText("À l'arrêt")).toBeVisible();
    await expect(row.getByText(/^DI-\d{4}-\d{5}/)).toBeVisible();
    await page.goto(`${base}?tab=parc&q=${id}`);
    await expect(page.getByRole("row").filter({ hasText: `Échographe ${id}` }).getByText("En panne")).toBeVisible();

    // OT → intervention corrective créée et liée
    await page.goto(`${base}?tab=demandes`);
    await row.getByRole("button", { name: "Créer l'intervention" }).click();
    await page.waitForURL(/\/biomedical\/interventions\//);
    await expect(page.getByRole("heading", { name: new RegExp(`Sonde HS ${id}`) })).toBeVisible();

    // Résolution (texte obligatoire) → équipement de nouveau en service
    await page.goto(`${base}?tab=demandes`);
    await expect(row.getByText("En cours")).toBeVisible();
    await row.getByRole("button", { name: "Résoudre" }).click();
    await row.getByRole("textbox", { name: "Résolution (obligatoire)" }).fill("[FICTIF] Sonde remplacée");
    await row.locator("form button[type=submit]").click();
    await expect(row.getByText("Résolu", { exact: true })).toBeVisible();
    await page.goto(`${base}?tab=parc&q=${id}`);
    await expect(page.getByRole("row").filter({ hasText: `Échographe ${id}` }).getByText("En service")).toBeVisible();

    // Plan de maintenance échu → planning « en retard »
    await page.getByRole("link", { name: new RegExp(`Échographe ${id}`) }).click();
    await page.getByRole("button", { name: "Nouveau plan" }).click();
    await page.fill("dialog[open] #f-maintenancePlan-label", `[FICTIF] Préventif annuel ${id}`);
    await page.fill("dialog[open] #f-maintenancePlan-next_due_on", iso(-10));
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.goto(`${base}?tab=planning&year=${iso(-10).slice(0, 4)}`);
    await expect(page.getByRole("row").filter({ hasText: `Préventif annuel ${id}` }).getByTitle("En retard")).toBeVisible();

    // Tableau de bord : indicateurs calculés (définitions disponibles)
    await page.goto(base);
    await expect(page.getByText("Disponibilité", { exact: true })).toBeVisible();
    await expect(page.getByText("Définitions des indicateurs")).toBeVisible();
    // Format tableau de bord : tuiles et « À faire maintenant » (le préventif échu y figure)
    await expect(page.getByText(/^Disponibilité \d{4}$/)).toBeVisible();
    await expect(page.locator("#base-a-faire").getByText(/^Préventif échu/).first()).toBeVisible();

    // Budget : ligne « Pièces » (remplacée si elle existe) et coût saisi
    const year = new Date().getUTCFullYear();
    await page.goto(`${base}?tab=budget&year=${year}`);
    const pieces = page.getByRole("row").filter({ hasText: /^Pièces/ });
    if (await pieces.getByRole("button", { name: "Supprimer" }).count()) await pieces.getByRole("button", { name: "Supprimer" }).click();
    await expect(pieces.getByRole("button", { name: "Supprimer" })).toHaveCount(0);
    await page.getByRole("button", { name: "Ligne de budget" }).click();
    await page.selectOption("dialog[open] #f-gmaoBudgetLine-category", "pieces");
    await page.fill("dialog[open] #f-gmaoBudgetLine-amount", "1000");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(pieces.getByRole("button", { name: "Supprimer" })).toHaveCount(1);
    await page.getByRole("button", { name: "Nouveau coût" }).click();
    await page.fill("dialog[open] #f-maintenanceCost-label", `[FICTIF] Sonde ${id}`);
    await page.fill("dialog[open] #f-maintenanceCost-amount", "250");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.getByRole("row").filter({ hasText: `Sonde ${id}` })).toBeVisible();

    // Lecture : consultation sans écriture
    await login(page, "lecture@exemple.test");
    await page.goto(`${base}?tab=demandes`);
    await expect(page.getByRole("row").filter({ hasText: `Sonde HS ${id}` })).toBeVisible();
    await expect(page.getByRole("button", { name: "Nouvelle demande" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Paramètres GMAO" })).toHaveCount(0);
  });
});

test.describe("GMAO — référentiels d'intervention", () => {
  test("technicien, protocole + checklist, ECME étalonné → intervention tracée ; checklist incomplète bloquante", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const code = `ECME-${id}`;
    page.on("dialog", (d) => void d.accept());
    await login(page, "cdp@exemple.test");
    await page.goto("/biomedical?view=bases");
    await page.getByRole("link", { name: new RegExp(PROJECT) }).first().click();
    await page.waitForURL(/\/biomedical\/bases\//);
    const base = page.url().split("?")[0]!;
    const submit = async () => { await page.locator("dialog[open] button[type=submit]").click(); await expect(page.locator("dialog[open]")).toHaveCount(0); };

    // Référentiels : technicien, protocole (constat + mesure sourcée), ECME + étalonnage
    await page.goto(`${base}?tab=referentiels`);
    await page.getByRole("button", { name: "Nouveau technicien" }).click();
    await page.fill("dialog[open] #f-gmaoTechnician-full_name", `[FICTIF] Tech ${id}`);
    await page.fill("dialog[open] #f-gmaoTechnician-hourly_rate", "50");
    await submit();
    await expect(page.getByRole("row").filter({ hasText: `Tech ${id}` })).toBeVisible();

    await page.getByRole("button", { name: "Nouveau protocole" }).click();
    await page.fill("dialog[open] #f-gmaoProtocol-name", `[FICTIF] Préventif moniteur ${id}`);
    await page.fill("dialog[open] #f-gmaoProtocol-revision", "A");
    await submit();
    await page.getByRole("link", { name: `[FICTIF] Préventif moniteur ${id}` }).click();
    await page.getByRole("button", { name: "Nouveau point" }).click();
    await page.fill("dialog[open] #f-gmaoProtocolItem-label", "[FICTIF] Inspection visuelle");
    await submit();
    await page.getByRole("button", { name: "Nouveau point" }).click();
    await page.fill("dialog[open] #f-gmaoProtocolItem-label", "[FICTIF] Courant de fuite");
    await page.selectOption("dialog[open] #f-gmaoProtocolItem-kind", "mesure");
    await page.fill("dialog[open] #f-gmaoProtocolItem-unit", "µA");
    await page.fill("dialog[open] #f-gmaoProtocolItem-max_value", "100");
    await page.fill("dialog[open] #f-gmaoProtocolItem-criterion_source", "[FICTIF] Notice fabricant");
    await submit();
    await expect(page.getByText("≤ 100 µA")).toBeVisible();
    await expect(page.locator("#protocole-a-faire").getByText("Protocole complet, aucune checklist en attente.")).toBeVisible();
    await expect(page.getByText("Jamais utilisé en intervention").first()).toBeVisible();

    await page.goto(`${base}?tab=referentiels`);
    await page.getByRole("button", { name: "Nouvel instrument" }).click();
    await page.fill("dialog[open] #f-tool-code", code);
    await page.fill("dialog[open] #f-tool-designation", `[FICTIF] Analyseur de sécurité ${id}`);
    await submit();
    await expect(page.getByRole("row").filter({ hasText: code }).getByText("Non étalonné")).toBeVisible();
    await page.getByRole("link", { name: code }).click();
    await expect(page.locator("#outil-a-faire").getByText("Aucun étalonnage enregistré")).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer un étalonnage" }).click();
    await page.fill("dialog[open] #f-toolCalibration-calibrated_on", iso(-30));
    await page.fill("dialog[open] #f-toolCalibration-due_on", iso(335));
    await page.fill("dialog[open] #f-toolCalibration-certificate_ref", `[FICTIF] CERT-${id}`);
    await submit();
    await expect(page.getByText("Étalonnage valide")).toBeVisible();
    await expect(page.locator("#outil-a-faire").getByText("Instrument utilisable, rien à faire.")).toBeVisible();
    await expect(page.getByText("335 j restants")).toBeVisible();

    // Intervention préventive : intervenant, ECME, checklist
    await page.goto(`${base}?tab=interventions`);
    await page.getByRole("button", { name: "Nouvelle intervention" }).click();
    await page.fill("dialog[open] #f-intervention-title", `[FICTIF] Préventif ${id}`);
    await page.locator("dialog[open]").getByLabel("Maintenance préventive").check();
    await page.selectOption("dialog[open] #f-intervention-result", "conforme");
    await submit();
    await page.getByRole("link", { name: new RegExp(`Préventif ${id}`) }).click();
    await page.waitForURL(/\/biomedical\/interventions\//);

    await page.getByRole("button", { name: "Ajouter un intervenant" }).click();
    const tech = await page.locator("dialog[open] #f-interventionWorker-technician_id option", { hasText: `Tech ${id}` }).getAttribute("value");
    await page.selectOption("dialog[open] #f-interventionWorker-technician_id", tech!);
    await page.fill("dialog[open] #f-interventionWorker-hours", "2,5");
    await submit();
    await expect(page.getByText("Total : 2,5 h")).toBeVisible();

    await page.getByRole("button", { name: "Ajouter un instrument" }).click();
    const tool = await page.locator("dialog[open] #f-interventionTool-tool_id option", { hasText: code }).getAttribute("value");
    await page.selectOption("dialog[open] #f-interventionTool-tool_id", tool!);
    await submit();
    await expect(page.getByText(/étalonné jusqu'au/)).toBeVisible();

    const proto = await page.locator("select[aria-label=Protocole] option", { hasText: `Préventif moniteur ${id}` }).getAttribute("value");
    await page.selectOption("select[aria-label=Protocole]", proto!);
    await page.getByRole("button", { name: "Démarrer la checklist" }).click();
    await expect(page.getByText("0/2 renseignés")).toBeVisible();

    // Terminer refusé tant que la checklist est incomplète
    await page.getByRole("button", { name: "Terminer" }).click();
    await expect(page.getByText(/Checklist incomplète/)).toBeVisible();

    const visual = page.getByRole("listitem").filter({ hasText: "[FICTIF] Inspection visuelle" });
    await visual.getByLabel("Constat").selectOption("ok");
    await visual.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText("1/2 renseignés")).toBeVisible();
    const leak = page.getByRole("listitem").filter({ hasText: "[FICTIF] Courant de fuite" });
    await leak.getByLabel("Valeur").fill("150");
    await leak.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText("2/2 renseignés")).toBeVisible();
    await expect(page.getByText("1 non conforme(s)")).toBeVisible();
    await page.getByRole("button", { name: "Terminer" }).click();
    await expect(page.getByRole("button", { name: "Rouvrir" })).toBeVisible();

    // Traçabilité : l'instrument liste l'intervention ; heures du technicien cumulées
    await page.goto(`${base}?tab=referentiels`);
    await expect(page.getByRole("row").filter({ hasText: `Tech ${id}` }).getByText("2,5 h")).toBeVisible();
    await page.getByRole("link", { name: code }).click();
    await expect(page.getByRole("link", { name: new RegExp(`Préventif ${id}`) })).toBeVisible();
  });
});

test.describe("GMAO — logistique (stock par base, accessoires, atelier)", () => {
  test("entrée valorisée → transfert → accessoire → atelier (diagnostic, intervention, pièce, sortie réparée)", async ({ page }) => {
    test.setTimeout(120_000);
    const id = uniq();
    const ref = `P-${id}`;
    page.on("dialog", (d) => void d.accept());
    await login(page, "cdp@exemple.test");
    await page.goto("/biomedical?view=bases");
    await page.getByRole("link", { name: new RegExp(PROJECT) }).first().click();
    await page.waitForURL(/\/biomedical\/bases\//);
    const base = page.url().split("?")[0]!;
    const submit = async () => { await page.locator("dialog[open] button[type=submit]").click(); await expect(page.locator("dialog[open]")).toHaveCount(0); };

    // Pièce (catalogue) puis entrée valorisée dans le magasin de la base
    await page.goto("/biomedical?view=stock");
    await page.getByRole("button", { name: "Nouvelle pièce" }).click();
    await page.fill("dialog[open] #f-part-reference", ref);
    await page.fill("dialog[open] #f-part-designation", `[FICTIF] Batterie ${id}`);
    await submit();
    await page.goto(`${base}?tab=stock`);
    await page.getByRole("button", { name: "Entrée en stock" }).click();
    const opt = await page.locator("dialog[open] #f-stockMovement-part_id option", { hasText: ref }).getAttribute("value");
    await page.selectOption("dialog[open] #f-stockMovement-part_id", opt!);
    await page.fill("dialog[open] #f-stockMovement-quantity", "5");
    await page.fill("dialog[open] #f-stockMovement-unit_cost", "20");
    await submit();
    const row = page.getByRole("row").filter({ hasText: ref });
    await expect(row.getByRole("cell", { name: /^5/ }).first()).toBeVisible();
    await expect(row.getByText("100 DJF")).toBeVisible();

    // Transfert de 2 vers le magasin central
    await page.getByRole("button", { name: "Transfert entre magasins" }).click();
    const form = page.getByRole("form", { name: "Transfert entre magasins" });
    await form.getByLabel("Pièce").selectOption(opt!);
    await form.getByLabel("Sens").selectOption("out");
    await form.getByLabel("Quantité").fill("2");
    await form.getByRole("button", { name: "Transférer" }).click();
    await expect(row.getByText("60 DJF")).toBeVisible();

    // Équipement de la base + accessoire
    await page.goto(`${base}?tab=parc`);
    await page.getByRole("button", { name: "Nouvel équipement" }).click();
    await page.fill("dialog[open] #f-equipment-designation", `[FICTIF] Défibrillateur ${id}`);
    await submit();
    await page.goto(`${base}?tab=parc&q=${id}`);
    await page.getByRole("link", { name: new RegExp(`Défibrillateur ${id}`) }).click();
    await page.getByRole("button", { name: "Nouvel accessoire" }).click();
    await page.fill("dialog[open] #f-equipmentAccessory-designation", "[FICTIF] Palettes adultes");
    await page.selectOption("dialog[open] #f-equipmentAccessory-status", "manquant");
    await submit();
    await expect(page.getByRole("row").filter({ hasText: "Palettes adultes" }).getByText("Manquant")).toBeVisible();

    // Atelier : entrée → diagnostic → réparation
    await page.goto(`${base}?tab=atelier`);
    await page.getByRole("button", { name: "Entrée en atelier" }).click();
    const eqOpt = await page.locator("dialog[open] #f-workshopJob-equipment_id option", { hasText: `Défibrillateur ${id}` }).getAttribute("value");
    await page.selectOption("dialog[open] #f-workshopJob-equipment_id", eqOpt!);
    await page.fill("dialog[open] #f-workshopJob-condition_in", "[FICTIF] Ne s'allume pas");
    await submit();
    const job = page.getByRole("row").filter({ hasText: `Défibrillateur ${id}` });
    await expect(job.getByText(/^AT-\d{4}-\d{5}/)).toBeVisible();
    await job.getByRole("button", { name: "Diagnostic" }).click();
    await expect(job.getByRole("button", { name: "En réparation" })).toBeVisible();
    await job.getByRole("button", { name: "En réparation" }).click();
    await expect(page.getByText("Diagnostic requis pour cette étape.")).toBeVisible();
    await job.getByRole("button", { name: new RegExp(`Défibrillateur ${id}`) }).click();
    await page.fill("dialog[open] #f-workshopJob-diagnosis", "[FICTIF] Batterie hors service");
    await submit();
    await job.getByRole("button", { name: "En réparation" }).click();
    await expect(job.getByText("En réparation", { exact: true })).toBeVisible();

    // Intervention liée : pièce prélevée dans le magasin de la base
    await job.getByRole("button", { name: "Créer l'intervention" }).click();
    await page.waitForURL(/\/biomedical\/interventions\//);
    // Réservation : 4 refusées (3 en stock), 2 réservées ; la consommation solde la réservation
    await page.getByRole("button", { name: "Réserver des pièces" }).click();
    await page.selectOption("dialog[open] #f-partReservation-part_id", opt!);
    await page.fill("dialog[open] #f-partReservation-quantity", "4");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]").getByText(/Stock disponible insuffisant/)).toBeVisible();
    await page.fill("dialog[open] #f-partReservation-quantity", "2");
    await submit();
    await expect(page.getByText(/0 \/ 2 +consommé/)).toBeVisible();
    await page.getByRole("button", { name: "Consommer une pièce" }).click();
    await page.selectOption("dialog[open] #f-stockMovement-part_id", opt!);
    await page.fill("dialog[open] #f-stockMovement-quantity", "1");
    await submit();
    await expect(page.getByText(new RegExp(`Batterie ${id} × 1`))).toBeVisible();
    await expect(page.getByText(/1 \/ 2 +consommé/)).toBeVisible();
    await page.goto(`${base}?tab=stock&q=${ref}`);
    await expect(page.getByRole("row").filter({ hasText: ref }).getByText("40 DJF")).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: ref }).getByText("dispo. 1")).toBeVisible();

    // Sortie : réparation à décrire, puis équipement de nouveau en service
    await page.goto(`${base}?tab=atelier`);
    await job.getByRole("button", { name: "Sortie" }).click();
    await job.getByRole("button", { name: "Valider la sortie" }).click();
    await expect(page.getByText("Décrivez la réparation effectuée avant la sortie.")).toBeVisible();
    await job.getByRole("button", { name: "Annuler" }).click();
    await job.getByRole("button", { name: new RegExp(`Défibrillateur ${id}`) }).click();
    await page.fill("dialog[open] #f-workshopJob-repair_done", "[FICTIF] Batterie remplacée, test fonctionnel OK");
    await submit();
    await job.getByRole("button", { name: "Sortie" }).click();
    await job.getByLabel("Remis à").fill("[FICTIF] Urgences");
    await job.getByRole("button", { name: "Valider la sortie" }).click();
    await expect(job.getByText("Réparé")).toBeVisible();
    await page.goto(`${base}?tab=parc&q=${id}`);
    await expect(page.getByRole("row").filter({ hasText: `Défibrillateur ${id}` }).getByText("En service")).toBeVisible();
  });
});

test.describe("GMAO — documentation technique et indicateurs complémentaires", () => {
  test("modèle sans documentation → manuel téléversé → visible sur la fiche ; indicateurs complémentaires et classement", async ({ page }) => {
    test.setTimeout(90_000);
    const id = uniq();
    const maker = `[FICTIF] Fabricant ${id}`;
    await login(page, "cdp@exemple.test");
    await page.goto("/biomedical?view=bases");
    await page.getByRole("link", { name: new RegExp(PROJECT) }).first().click();
    await page.waitForURL(/\/biomedical\/bases\//);
    const base = page.url().split("?")[0]!;

    await page.goto(`${base}?tab=parc`);
    await page.getByRole("button", { name: "Nouvel équipement" }).click();
    await page.fill("dialog[open] #f-equipment-designation", `[FICTIF] Ventilateur ${id}`);
    await page.fill("dialog[open] #f-equipment-manufacturer", maker);
    await page.fill("dialog[open] #f-equipment-model", "V-300");
    await page.fill("dialog[open] #f-equipment-acquisition_value", "1500000");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);

    await page.goto(`${base}?tab=documents`);
    const card = page.getByRole("heading", { name: new RegExp(`Fabricant ${id} V-300`) }).locator("xpath=../..");
    await expect(card.getByText("Aucune documentation technique pour ce modèle.")).toBeVisible();
    await card.getByRole("button", { name: "Ajouter un document" }).click();
    const form = page.getByRole("form", { name: new RegExp(`Ajouter un document pour .*${id}`) });
    await form.getByLabel("Fichier").setInputFiles({ name: "manuel-service.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%[FICTIF]\n%%EOF\n") });
    await form.getByLabel("Titre (facultatif)").fill(`[FICTIF] Manuel de service ${id}`);
    await form.getByRole("button", { name: "Téléverser" }).click();
    const link = page.getByRole("link", { name: `[FICTIF] Manuel de service ${id}` });
    await expect(link).toBeVisible();
    const res = await page.request.get((await link.getAttribute("href"))!);
    expect(res.status()).toBe(200);

    await page.goto(`${base}?tab=parc&q=${id}`);
    await page.getByRole("link", { name: new RegExp(`Ventilateur ${id}`) }).click();
    await expect(page.getByRole("heading", { name: "Documentation technique du modèle" })).toBeVisible();
    await expect(page.getByRole("link", { name: `[FICTIF] Manuel de service ${id}` })).toBeVisible();

    await page.goto(base);
    await expect(page.getByRole("heading", { name: "Indicateurs complémentaires" })).toBeVisible();
    await expect(page.getByText("Taux de panne", { exact: true })).toBeVisible();
    await expect(page.getByText("Backlog", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Équipements les plus coûteux et les plus en panne" })).toBeVisible();
  });
});
