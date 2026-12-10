import { expect, test, type Page } from "@playwright/test";
import { createOrg, login, uniq } from "./helpers";

const ENTITY = "DEMO-FR — [FICTIF] Démo Ingénierie France";
const PROJECT = "DEMO-DJ-2026-001"; // projet fictif du seed
const today = () => new Date().toISOString().slice(0, 10);
const esc = (s: string) => s.replace(/[[\]]/g, "\\$&");

async function submit(page: Page) {
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

async function newPerson(page: Page, name: string, employer: { entity?: string; org?: string }) {
  await page.goto("/resources?tab=hr");
  await page.getByRole("button", { name: "Nouvelle personne" }).click();
  await page.fill("dialog[open] #f-hrPerson-full_name", name);
  if (employer.entity) await page.selectOption("dialog[open] #f-hrPerson-employer_entity_id", { label: employer.entity });
  if (employer.org) await page.selectOption("dialog[open] #f-hrPerson-employer_org_id", { label: employer.org });
  await submit(page);
  await page.getByRole("link", { name: new RegExp(esc(name)) }).click();
  await page.waitForURL(/\/resources\/hr\//);
}

test.describe("paie détaillée par personne et par projet (retour utilisateur 2026-12-09)", () => {
  test("salarié : lignes de paie préremplies, répartition projet ; consultant : facture rattachée ; vue Paie par personne et par projet", async ({ page }) => {
    test.setTimeout(180_000);
    page.on("dialog", (d) => void d.accept());
    const id = uniq();
    const emp = `[FICTIF] Salariée ${id}`;
    const ext = `[FICTIF] Consultant ${id}`;
    const org = `[FICTIF] Cabinet ${id}`;
    await login(page, "admin@exemple.test");

    // Salariée DEMO-FR : coût mensuel EUR, affectée à 50 % au projet ce mois-ci
    await newPerson(page, emp, { entity: ENTITY });
    await page.getByRole("button", { name: "Nouveau coût mensuel" }).click();
    await page.fill("dialog[open] #f-hrCostRate-currency", "EUR");
    await page.fill("dialog[open] #f-hrCostRate-gross_salary", "4000");
    await page.fill("dialog[open] #f-hrCostRate-employer_charges", "1800");
    await submit(page);
    await page.getByRole("button", { name: "Affecter à un projet" }).click();
    const form = page.getByRole("form", { name: "Affecter à un projet" });
    const opt = await form.locator("select option", { hasText: PROJECT }).getAttribute("value");
    await form.locator("select").selectOption(opt!);
    await form.getByLabel("% du temps").fill("50");
    await form.getByRole("button", { name: "Affecter", exact: true }).click();
    await expect(form).toHaveCount(0);

    // Versement de paie du mois, puis détail par salarié depuis sa fiche
    await page.goto("/finance?view=paie&mode=versements");
    await page.getByRole("button", { name: "Nouveau versement de paie" }).click();
    await page.selectOption("dialog[open] #f-payrollRun-legal_entity_id", { label: ENTITY });
    await page.fill("dialog[open] #f-payrollRun-period", today());
    await page.fill("dialog[open] #f-payrollRun-reference", `PAIE-${id}`);
    await page.fill("dialog[open] #f-payrollRun-currency", "EUR");
    await page.fill("dialog[open] #f-payrollRun-amount", "5800");
    await submit(page);
    const runRow = page.getByRole("row").filter({ hasText: `PAIE-${id}` });
    await expect(runRow).toContainText("Non détaillée par salarié");
    await runRow.getByRole("link", { name: `PAIE-${id}` }).click();
    await page.waitForURL(/\/finance\/payroll\//);
    await page.getByRole("button", { name: "Préremplir depuis les salariés" }).click();
    const line = page.getByRole("row").filter({ hasText: emp });
    await expect(line).toContainText(/5[\s  ]800,00/);
    // Tableau de bord de la fiche paie : nets à renseigner, hors-projet (50 % non affecté), reste à payer, cycle
    const todo2 = page.locator("#paie-a-faire-fiche");
    await expect(todo2).toContainText(/Renseigner le net de \d+ salarié/);
    await expect(todo2).toContainText(/hors projet/);
    await expect(todo2).toContainText(/Payer le reste/);
    await expect(page.locator("#paie-cycle")).toContainText(/Cycle de la paie \(1\/6\)|Cycle de la paie \(2\/6\)/);
    await expect(page.locator("#paie-cycle")).toContainText("Structure du coût employeur");
    const split = page.locator("#paie-projets");
    await expect(split).toContainText(PROJECT);
    // Second préremplissage : rien à ajouter, pas de doublon
    await page.getByRole("button", { name: "Préremplir depuis les salariés" }).click();
    await expect(page.getByText(/Aucun salarié à ajouter/)).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: emp })).toHaveCount(1);

    // Consultant externe : facture fournisseur validée rattachée à la personne
    await createOrg(page, org, "Fournisseur");
    await newPerson(page, ext, { org });
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: PROJECT, exact: true }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await page.goto(`${page.url().split("?")[0]}?tab=finances`);
    await page.getByRole("button", { name: "Nouvelle facture fournisseur" }).click();
    await page.selectOption("dialog[open] #f-invoice-org_id", { label: org });
    await page.fill("dialog[open] #f-invoice-number", `HONO-${id}`);
    await page.fill("dialog[open] #f-invoice-issue_date", today());
    await page.fill("dialog[open] #f-invoice-amount_ht", "150000");
    await submit(page);
    const inv = page.getByRole("row").filter({ hasText: `HONO-${id}` });
    await inv.getByRole("button", { name: "Valider", exact: true }).click();
    await expect(inv.getByText("Validée")).toBeVisible();

    // Non rattachée : signalée dans la vue Paie, rattachement depuis la fiche facture
    await page.goto("/finance?view=paie");
    const todo = page.locator("#paie-a-faire");
    await expect(todo).toContainText(`HONO-${id}`);
    await todo.locator("li").filter({ hasText: `HONO-${id}` }).getByRole("link").first().click();
    await page.waitForURL(/\/finance\/invoices\//);
    await page.getByLabel("Intervenant (consultant)").selectOption({ label: `${ext} — ${org}` });
    await expect(page.getByLabel("Intervenant (consultant)")).toBeEnabled();

    // Vue Paie par personne : salariée (coût, projet) et consultant (facture HT, projet)
    await page.goto("/finance?view=paie");
    const empRow = page.getByRole("row").filter({ hasText: emp });
    await expect(empRow).toContainText(/5[\s  ]800/);
    await expect(empRow).toContainText(PROJECT);
    await expect(empRow).toContainText(/2[\s  ]900/); // 50 % affecté au projet
    const extRow = page.getByRole("row").filter({ hasText: ext });
    await expect(extRow).toContainText(/150[\s  ]000/);
    await expect(extRow).toContainText(PROJECT);
    await expect(page.getByText(`Facture HONO-${id} non rattachée à un consultant`)).toHaveCount(0);

    // Vue par projet : les deux personnes sur le projet
    await page.getByRole("link", { name: "Par projet" }).click();
    await page.waitForURL(/mode=projets/);
    const projRow = page.getByRole("row").filter({ hasText: PROJECT });
    await expect(projRow).toContainText(emp);
    await expect(projRow).toContainText(ext);

    // Le technicien n'a pas accès aux coûts de paie
    await login(page, "tech@exemple.test");
    await page.goto("/finance?view=paie");
    await expect(page.getByText(emp)).toHaveCount(0);
  });
});
