import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/** Cycle de vie équipement en 9 états (2026-12-11) : étapes, preuve par intervention validée, autorisation humaine. Données [FICTIF]. */
test("cycle de vie : de Commandé à Autorisé à l'exploitation puis maintenance", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  let eq = "", project = "";
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const tenant = a!.tenant_id as string;
      await tx`SELECT set_config('app.user_id', ${a!.id as string}, true), set_config('app.tenant_id', ${tenant}, true)`;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND code = 'DEMO-FR'`;
      const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency)
        VALUES (${tenant}, ${`CVE-${id}`}, ${`[FICTIF] Projet cycle ${id}`}, ${e!.id}, 'installation', 'EUR') RETURNING id`;
      project = p!.id as string;
      const [s] = await tx`INSERT INTO sites (tenant_id, name) VALUES (${tenant}, ${`[FICTIF] Site cycle ${id}`}) RETURNING id`;
      const [q] = await tx`INSERT INTO equipment (tenant_id, code, designation, project_id, site_id) VALUES (${tenant}, ${`EQ-CV${id}`}, '[FICTIF] Respirateur', ${project}, ${s!.id}) RETURNING id`;
      eq = q!.id as string;
    });
    // Intervention validée couvrant installation, MES et formation (preuve)
    const validated = async () => sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      await tx`SELECT set_config('app.user_id', ${a!.id as string}, true), set_config('app.tenant_id', ${a!.tenant_id as string}, true)`;
      const [i] = await tx`INSERT INTO interventions (tenant_id, project_id, types, title, started_on)
        VALUES (${a!.tenant_id}, ${project}, ${["installation", "mes", "formation"]}, ${`[FICTIF] Installation et MES ${id}`}, current_date) RETURNING id, code`;
      await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id, result) VALUES (${a!.tenant_id}, ${i!.id}, ${eq}, 'conforme')`;
      await tx`UPDATE interventions SET status = 'terminee', result = 'conforme' WHERE id = ${i!.id}`;
      await tx`UPDATE interventions SET status = 'validee' WHERE id = ${i!.id}`;
      return String(i!.code);
    });

    await login(page, "admin@exemple.test");
    await page.goto(`/biomedical/equipment/${eq}`);
    const card = page.locator("#cycle-de-vie");
    await expect(card).toContainText("Non suivi");
    await expect(card.locator("li[data-stage]")).toHaveCount(9);
    const record = async (label: string, note?: string) => {
      await card.locator("#lifecycle-stage").selectOption({ label });
      if (note) await card.locator("#lifecycle-note").fill(note);
      await card.getByRole("button", { name: /Enregistrer l'étape|Autoriser l'exploitation/ }).click();
      await expect(card.locator(`li[data-state=current]`)).toContainText(label);
    };
    await record("Commandé");
    await record("Réceptionné");
    await record("Affecté");
    await record("Prérequis validés", "Alimentation et fluides vérifiés [FICTIF]");

    // Installation : pas de preuve → bouton désactivé
    await expect(card.locator("#lifecycle-stage")).toHaveValue("installe");
    await expect(card).toContainText("Aucune intervention d'installation validée");
    await expect(card.getByRole("button", { name: "Enregistrer l'étape" })).toBeDisabled();
    const code = await validated();
    await page.reload();
    await expect(card.locator("#lifecycle-evidence")).toContainText(code);
    await card.locator("#lifecycle-evidence").selectOption({ index: 1 });
    await record("Installé");
    await card.locator("#lifecycle-evidence").selectOption({ index: 1 });
    await record("Mis en service");
    await card.locator("#lifecycle-evidence").selectOption({ index: 1 });
    await record("Formation réalisée");

    // Autorisation : décision humaine habilitée, bloquée par une réserve bloquante
    await expect(card).toContainText("vous êtes habilité");
    await sql`INSERT INTO reservations (tenant_id, project_id, equipment_id, title, is_blocking)
      SELECT tenant_id, ${project}, ${eq}, '[FICTIF] Alarme défaillante', true FROM equipment WHERE id = ${eq}`;
    await card.getByRole("button", { name: "Autoriser l'exploitation" }).click();
    await expect(card.getByRole("alert")).toContainText(/réserve bloquante/i);
    await sql`UPDATE reservations SET is_blocking = false WHERE equipment_id = ${eq}`;
    // Autorisation clinique séparée de l'état technique (0045) : refusée tant que l'équipement est en panne
    await sql`UPDATE equipment SET status = 'en_panne' WHERE id = ${eq}`;
    await card.getByRole("button", { name: "Autoriser l'exploitation" }).click();
    await expect(card.getByRole("alert")).toContainText(/techniquement|en panne/i);
    await sql`UPDATE equipment SET status = 'en_stock' WHERE id = ${eq}`;
    await page.reload();
    await expect(card.locator("[data-axis=deployment]")).toHaveText("Formation réalisée");
    await expect(card.locator("[data-axis=clinical]")).toHaveText("Non autorisé");
    await expect(card.locator("#axes")).toHaveAttribute("data-usable", "non");
    await card.getByRole("button", { name: "Autoriser l'exploitation" }).click();
    await expect(card.locator("li[data-state=current]")).toContainText("Autorisé à l'exploitation");
    await expect(page.locator("#cycle-historique li").first()).toContainText("Autorisé à l'exploitation");
    await expect(page.locator("#cycle-historique")).toContainText(code);
    await expect(card.locator("[data-axis=deployment]")).toHaveText("Terminé");
    await expect(card.locator("[data-axis=technical]")).toHaveText("En service");
    await expect(card.locator("#axes")).toHaveAttribute("data-usable", "oui");
    // Audit 2026-12 : réserve redevenue bloquante APRÈS l'autorisation ⇒ verdict suspendu jusqu'à la levée
    await sql`UPDATE reservations SET is_blocking = true WHERE equipment_id = ${eq}`;
    await page.reload();
    await expect(card.locator("[data-axis=clinical]")).toHaveText("Suspendu");
    await expect(card.locator("#axes")).toHaveAttribute("data-usable", "non");
    await expect(card.locator("[data-axis-issue=reserve_bloquante]")).toBeVisible();
    await sql`UPDATE reservations SET is_blocking = false WHERE equipment_id = ${eq}`;
    await page.reload();
    await expect(card.locator("#axes")).toHaveAttribute("data-usable", "oui");

    await record("En maintenance", "Préventif annuel [FICTIF]");
    await expect(card.locator("#lifecycle-stage")).toHaveValue("autorise");
    await expect(card.locator("[data-axis=clinical]")).toHaveText("Suspendu");
    // Panne déclarée par la GMAO pendant la suspension : l'état technique n'est plus écrasé à la réautorisation, qui est refusée
    await sql`UPDATE equipment SET status = 'en_panne' WHERE id = ${eq}`;
    await card.getByRole("button", { name: "Autoriser l'exploitation" }).click();
    await expect(card.getByRole("alert")).toContainText(/techniquement|en panne/i);
  } finally {
    if (eq) await sql`UPDATE equipment SET archived_at = now() WHERE id = ${eq}`;
    if (project) await sql`UPDATE projects SET archived_at = now() WHERE id = ${project}`;
    await sql.end();
  }
});
