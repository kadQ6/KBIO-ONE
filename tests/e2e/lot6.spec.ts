import { expect, test, type Page } from "@playwright/test";
import { startFakeAnthropic, type FakeAnthropic } from "../fake-anthropic";
import { closeRisks, login, uniq } from "./helpers";

const createdRisks: string[] = [];

const PROJECT = "DEMO-DJ-2026-001";
const FAKE_PORT = Number(process.env.E2E_FAKE_ANTHROPIC_PORT ?? 4599);
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

async function openProject(page: Page, tab?: string) {
  await page.goto(`/projects?q=${encodeURIComponent("bloc opératoire")}`);
  await page.getByRole("link", { name: /Installation bloc opératoire/ }).first().click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  if (tab) await page.goto(page.url().replace(/\?.*$/, "") + `?tab=${tab}`);
}

async function setAi(page: Page, consent: boolean, enabled: boolean) {
  await login(page, "admin@exemple.test");
  await page.goto("/settings/ai");
  await page.locator("input[name=data_consent]").setChecked(consent);
  await page.locator("input[name=enabled]").setChecked(enabled);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await page.waitForLoadState("networkidle"); // fin de l'action serveur avant toute navigation
}

test.describe("recette 6 — journal → action et risque → Aujourd'hui → rapport sourcé ; assistant IA (lot 6)", () => {
  test.afterAll(() => closeRisks(createdRisks));
  test("rapport sourcé sans IA", async ({ page }) => {
    const id = uniq();
    page.on("dialog", (d) => void d.accept());
    await login(page, "cdp@exemple.test");
    await openProject(page, "journal");
    await page.fill("#f-activity-title", `Réunion ${id}`);
    await page.fill("#f-activity-body", `[FICTIF] Livraison du bloc retardée ${id}.`);
    await page.getByRole("button", { name: "Enregistrer" }).first().click();
    await expect(page.getByText(`Livraison du bloc retardée ${id}`)).toBeVisible();

    // Action et risque associés à l'entrée de journal
    await page.getByRole("button", { name: "Créer une action" }).first().click();
    await page.fill("dialog[open] #f-action-title", `Relancer transporteur ${id}`);
    const me = await page.locator("dialog[open] #f-action-owner_id option", { hasText: "Camille" }).getAttribute("value");
    await page.selectOption("dialog[open] #f-action-owner_id", me!);
    await page.fill("dialog[open] #f-action-due_date", yesterday());
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.getByRole("button", { name: "Créer un risque" }).first().click();
    await page.fill("dialog[open] #f-risk-title", `Retard mise en service ${id}`);
    createdRisks.push(`Retard mise en service ${id}`);
    await page.selectOption("dialog[open] #f-risk-probability", "5");
    await page.selectOption("dialog[open] #f-risk-impact", "5");
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);

    // Retrouvés dans Aujourd'hui
    await page.goto("/today?vue=tout");
    await expect(page.getByText(`Relancer transporteur ${id}`)).toBeVisible();
    await expect(page.getByText(`Retard mise en service ${id}`)).toBeVisible();

    // Rapport sourcé
    await openProject(page, "reporting");
    await page.getByRole("button", { name: "Générer le rapport" }).click();
    await page.waitForURL(/\/reports\/[0-9a-f-]{36}$/);
    const reportUrl = page.url();
    await expect(page.getByRole("heading", { name: `Rapport ${PROJECT}` })).toBeVisible();
    const overdue = page.locator("li", { hasText: `Relancer transporteur ${id}` }).first(); // la 1re occurrence : section, la 2e : annexe des sources
    await expect(overdue).toBeVisible();
    await expect(overdue.getByRole("link", { name: new RegExp(`Réunion ${id}`) })).toBeVisible();
    await expect(page.locator("li", { hasText: `Retard mise en service ${id}` }).first().getByText("criticité 25")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sources citées" })).toBeVisible();
    await expect(page.getByText("Valeurs calculées par K'BIO ONE")).toBeVisible();
    await expect(page.locator("#rapport-a-faire").getByRole("link", { name: "Relire et valider le brouillon" })).toBeVisible();
    await expect(page.locator("#rapport-a-faire").getByText(/actions? en retard$/).first()).toBeVisible();
    // IA non configurée : aucun bouton de synthèse
    await expect(page.getByRole("button", { name: "Synthèse IA" })).toHaveCount(0);
    // La source ouvre l'enregistrement d'origine
    await overdue.getByRole("link", { name: new RegExp(`Réunion ${id}`) }).click();
    await expect(page).toHaveURL(/tab=journal/);
    await expect(page.getByText(`Livraison du bloc retardée ${id}`)).toBeVisible();
    // Validation : figé
    await page.goto(reportUrl);
    await page.getByRole("button", { name: "Valider le rapport" }).click();
    await expect(page.getByText("Validé", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Supprimer" })).toHaveCount(0);
    await expect(page.locator("#rapport-a-faire").getByRole("link", { name: "Relire et valider le brouillon" })).toHaveCount(0);
    // Le rapport validé est un instantané : clore l'action ne le modifie pas (et libère « Aujourd'hui » pour les autres parcours)
    await page.goto("/today?vue=tout");
    await page.locator("li", { hasText: `Relancer transporteur ${id}` }).getByRole("button", { name: "Fait" }).click();
    await expect(page.getByText(`Relancer transporteur ${id}`)).toHaveCount(0);
    await page.goto(reportUrl);
    await expect(page.locator("li", { hasText: `Relancer transporteur ${id}` }).first()).toBeVisible();
  });

  test("assistant IA : désactivé par défaut, autorisation admin, briefing sourcé, action confirmée, synthèse de rapport, journal des appels", async ({ page }) => {
    let fake: FakeAnthropic | null = null;
    try { fake = await startFakeAnthropic(FAKE_PORT); } catch { /* port occupé */ }
    test.skip(!fake, "faux serveur Anthropic indisponible");
    test.setTimeout(120_000);
    const id = uniq();
    page.on("dialog", (d) => void d.accept());
    const text = (t: string) => ({ content: [{ type: "text", text: t }] });
    try {
      await setAi(page, false, false); // état initial connu (désactivé par défaut)
      await login(page, "cdp@exemple.test");
      await page.goto("/assistant");
      await expect(page.getByText(/IA (indisponible|désactivée)/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Demander" })).toHaveCount(0);

      // Activation sans autorisation refusée, puis autorisation + activation
      await setAi(page, false, true);
      await expect(page.getByText("Cochez d'abord l'autorisation d'envoi de données.")).toBeVisible();
      await setAi(page, true, true);
      await page.reload();
      await expect(page.getByText("IA disponible pour cet espace.")).toBeVisible();

      // Briefing : outils en lecture, citations liées aux sources
      await login(page, "cdp@exemple.test");
      await page.getByRole("link", { name: "Briefing du jour" }).click();
      fake!.queue.push({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "b1", name: "mes_priorites", input: {} }] });
      fake!.queue.push(text("Priorité du jour [S1]. Donnée manquante : aucune autre."));
      await page.getByRole("button", { name: "Briefing du jour" }).click();
      await expect(page.getByText("Généré par IA")).toBeVisible();
      await expect(page.getByRole("link", { name: "S1", exact: true }).first()).toBeVisible();
      expect((fake!.requests.at(-1)!.body.messages as unknown[]).length).toBe(3);

      // Question → action proposée → confirmation explicite → créée
      fake!.queue.push({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "q1", name: "proposer_action", input: { code_projet: PROJECT, titre: `Action IA ${id}`, priorite: 2, motif: "[FICTIF]" } }] });
      fake!.queue.push(text("Je vous propose une action ; confirmez-la si elle convient."));
      await page.fill("#ai-question", `Que dois-je faire sur ${PROJECT} ?`);
      await page.getByRole("button", { name: "Demander" }).click();
      await expect(page.getByText("Modification proposée : nouvelle action")).toBeVisible();
      await page.getByRole("button", { name: "Créer cette action" }).click();
      await expect(page.getByText("Action créée dans")).toBeVisible();
      await openProject(page, "actions");
      await expect(page.getByText(`Action IA ${id}`)).toBeVisible();

      // Synthèse IA d'un rapport (faits calculés, citations)
      await openProject(page, "reporting");
      await page.getByRole("button", { name: "Générer le rapport" }).click();
      await page.waitForURL(/\/reports\/[0-9a-f-]{36}$/);
      fake!.queue.push(text(`Avancement : action en retard [S1] ${id}.`));
      await page.getByRole("button", { name: "Synthèse IA" }).click();
      await expect(page.getByText(`Avancement : action en retard`)).toBeVisible();
      await expect(page.getByText(/Modèle claude-haiku-5-5/)).toBeVisible();
      const sent = JSON.stringify(fake!.requests.at(-1)!.body);
      expect(sent).not.toMatch(/@exemple\.test/);

      // Journal des appels (admin)
      await login(page, "admin@exemple.test");
      await page.goto("/settings/ai");
      await expect(page.getByRole("cell", { name: "Briefing" }).first()).toBeVisible();
      await expect(page.getByRole("cell", { name: "Synthèse de rapport" }).first()).toBeVisible();
    } finally {
      await setAi(page, false, false).catch(() => undefined);
      await fake?.close();
    }
    await login(page, "cdp@exemple.test");
    await page.goto("/assistant");
    await expect(page.getByText("IA désactivée : un administrateur doit d'abord autoriser l'envoi de données à Anthropic.")).toBeVisible();
  });
});
