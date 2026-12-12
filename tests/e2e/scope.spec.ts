import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/** Périmètre global (entité, pays, projet, période) : bandeau permanent, listes préfiltrées, filtre de page prioritaire. Données [FICTIF]. */
test("périmètre : défini, indiqué partout, appliqué aux listes, remplacé par un filtre de page, effacé", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  const projects: string[] = [];
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const tenant = a!.tenant_id as string;
      await tx`SELECT set_config('app.user_id', ${a!.id as string}, true), set_config('app.tenant_id', ${tenant}, true)`;
      for (const [code, ent, country] of [["FR", "DEMO-FR", "FR"], ["DJ", "DEMO-DJ", "DJ"]]) {
        const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND code = ${ent!}`;
        const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency, country)
          VALUES (${tenant}, ${`SCP-${code}-${id}`}, ${`[FICTIF] Projet périmètre ${code} ${id}`}, ${e!.id}, 'installation', 'EUR', ${country!}) RETURNING id`;
        projects.push(p!.id as string);
      }
    });

    await login(page, "admin@exemple.test");
    await page.goto("/today");
    const bar = page.locator("#perimetre");
    await expect(bar).toHaveAttribute("data-scope", "vide");
    await bar.getByRole("button", { name: "Définir" }).click();
    const panel = page.getByRole("dialog");
    await panel.locator("#scope-entity option", { hasText: "DEMO-DJ" }).waitFor({ state: "attached" });
    await panel.locator("#scope-entity").selectOption({ label: (await panel.locator("#scope-entity option", { hasText: "DEMO-DJ" }).textContent())! });
    await panel.locator("#scope-country").selectOption("DJ");
    await panel.getByRole("button", { name: "Appliquer" }).click();
    await expect(bar).toHaveAttribute("data-scope", "actif");
    await expect(bar.locator("[data-dim=entity]")).toContainText("DEMO-DJ");
    await expect(bar.locator("[data-dim=country]")).toContainText("DJ");
    // Aujourd'hui n'applique pas le périmètre : le bandeau le dit
    await expect(bar.locator("[data-scope-here]")).toHaveAttribute("data-scope-here", "non");

    // Indication permanente : le bandeau suit sur une autre rubrique
    await page.goto("/business");
    await expect(page.locator("#perimetre [data-dim=entity]")).toContainText("DEMO-DJ");

    // Tableaux de bord : périmètre appliqué et signalé
    await page.goto("/projects");
    await expect(page.locator("[data-scope-applied]")).toHaveAttribute("data-scope-applied", "entity,country");
    await expect(page.getByRole("link", { name: new RegExp(`SCP-FR-${id}`) })).toHaveCount(0);
    await page.goto("/business");
    await expect(page.locator("[data-scope-applied]")).toHaveAttribute("data-scope-applied", "entity,country");
    await page.goto("/purchases");
    await expect(page.locator("[data-scope-applied]")).toHaveAttribute("data-scope-applied", "entity,country");
    await expect(page.locator("#perimetre [data-scope-here]")).toHaveAttribute("data-scope-here", "oui");
    await page.goto("/biomedical?view=interventions");
    await expect(page.locator("[data-scope-applied]")).toHaveAttribute("data-scope-applied", "entity,country");

    // Liste des projets : préfiltrée et signalée
    await page.goto(`/projects?view=liste&q=${id}`);
    await expect(page.locator("[data-scope-applied]")).toHaveAttribute("data-scope-applied", "entity,country");
    await expect(page.getByRole("link", { name: `SCP-DJ-${id}` })).toBeVisible();
    await expect(page.getByRole("link", { name: `SCP-FR-${id}` })).toHaveCount(0);
    // Un filtre de page (même « toutes ») l'emporte
    await page.goto(`/projects?view=liste&q=${id}&entity=&country=`);
    await expect(page.locator("[data-scope-applied]")).toHaveCount(0);
    await expect(page.getByRole("link", { name: `SCP-FR-${id}` })).toBeVisible();
    await expect(page.getByRole("link", { name: `SCP-DJ-${id}` })).toBeVisible();

    // Effacer
    await page.locator("#perimetre").getByRole("button", { name: "Effacer" }).click();
    await expect(page.locator("#perimetre")).toHaveAttribute("data-scope", "vide");
    await page.goto(`/projects?view=liste&q=${id}`);
    await expect(page.getByRole("link", { name: `SCP-FR-${id}` })).toBeVisible();
  } finally {
    for (const p of projects) await sql`UPDATE projects SET archived_at = now() WHERE id = ${p}`;
    await sql.end();
  }
});
