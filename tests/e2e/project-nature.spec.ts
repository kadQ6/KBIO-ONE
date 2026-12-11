import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/** Modèles de projet par nature (2026-12-11) : parcours, indicateurs, données, personnalisation, documents PDF. Données [FICTIF]. */
test("projet « Installation et mise en service » : phases, jalons, formulaire, personnalisation et documents", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  let project = "";
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const tenant = a!.tenant_id as string;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND code = 'DEMO-FR'`;
      const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency, start_date)
        VALUES (${tenant}, ${`NAT-${id}`}, ${`[FICTIF] Projet nature ${id}`}, ${e!.id}, 'installation', 'EUR', ${day(-30)}) RETURNING id`;
      project = p!.id as string;
      await tx`INSERT INTO milestones (tenant_id, project_id, title, due_date, status, achieved_on) VALUES (${tenant}, ${project}, 'Réception matériel', ${day(-20)}, 'atteint', ${day(-21)})`;
      await tx`INSERT INTO milestones (tenant_id, project_id, title, due_date) VALUES (${tenant}, ${project}, 'Dispatching', ${day(-2)})`;
      await tx`INSERT INTO equipment (tenant_id, code, designation, project_id) VALUES (${tenant}, ${`EQ-NAT${id}`}, '[FICTIF] Moniteur', ${project})`;
    });

    await login(page, "admin@exemple.test");
    await page.goto(`/projects/${project}`);
    const journey = page.locator("#parcours");
    await expect(journey).toContainText("Installation et mise en service");
    await expect(journey.locator("li")).toHaveCount(5);
    await expect(journey.locator("li[data-state]")).toHaveText([/Réception.*Fait/, /Dispatching.*En retard/, /MES.*Sans jalon/, /Formation.*Sans jalon/, /PV.*Sans jalon/]);
    await expect(page.locator("[data-indicator=phases] dd")).toHaveText("1 / 5");
    await expect(page.locator("[data-indicator=equipment] dd")).toHaveText("1");

    // Jalons des phases manquantes : créés sans toucher aux existants
    await journey.getByRole("button", { name: "Créer les jalons manquants (3)" }).click();
    await expect(journey.locator("li[data-state=sans_jalon]")).toHaveCount(0);
    await expect(journey.locator("li[data-state=fait]")).toHaveCount(1);
    expect((await sql`SELECT count(*)::int AS n FROM milestones WHERE project_id = ${project}`)[0]!.n).toBe(5);

    // Formulaire adapté à la nature : validation puis enregistrement
    const form = page.locator("#donnees-nature");
    await form.locator("#nature-planned_equipment").fill("abc");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect(form).toContainText("Valeur invalide");
    await form.locator("#nature-planned_equipment").fill("12");
    await form.locator("#nature-delivery_site").fill("[FICTIF] Bloc opératoire");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect(form.getByText("Enregistré.")).toBeVisible();
    expect((await sql`SELECT nature_data FROM projects WHERE id = ${project}`)[0]!.nature_data).toEqual({ planned_equipment: 12, delivery_site: "[FICTIF] Bloc opératoire" });

    // Documents du modèle : PDF réel ; document non retenu refusé
    const pdf = await page.request.get(`/projects/${project}/document/pv_reception`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await page.request.get(`/projects/${project}/document/rapport_parc`)).status()).toBe(404);

    // Personnalisation : phases, document ajouté, champ ajouté
    await page.getByRole("button", { name: "Personnaliser le modèle" }).click();
    const panel = page.getByRole("dialog");
    await panel.locator("#tpl-phases").fill("Réception\nEssais");
    await panel.getByLabel("Rapport de parc").check();
    await panel.locator("#tpl-extra").fill("Numéro de lot");
    await panel.getByRole("button", { name: "Enregistrer" }).click();
    await expect(panel.getByText("Enregistré")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(journey).toContainText("modèle personnalisé");
    await expect(journey.locator("li")).toHaveCount(2);
    await expect(page.locator("#nature-x_numero_de_lot")).toBeVisible();
    await expect(page.locator("#documents-modele").getByRole("link", { name: "Rapport de parc (PDF)" })).toBeVisible();
    expect((await page.request.get(`/projects/${project}/document/rapport_parc`)).status()).toBe(200);

    // Lecture seule : ni personnalisation ni formulaire
    await page.context().clearCookies();
    await login(page, "lecture@exemple.test");
    await page.goto(`/projects/${project}`);
    await expect(page.locator("#parcours")).toBeVisible();
    await expect(page.getByRole("button", { name: "Personnaliser le modèle" })).toHaveCount(0);
    await expect(page.locator("#donnees-nature")).toContainText("12");
    await expect(page.locator("#nature-planned_equipment")).toHaveCount(0);
  } finally {
    if (project) {
      await sql`UPDATE equipment SET archived_at = now() WHERE project_id = ${project}`;
      await sql`UPDATE projects SET archived_at = now() WHERE id = ${project}`;
    }
    await sql.end();
  }
});
