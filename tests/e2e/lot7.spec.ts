import "dotenv/config";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001";

async function demoIds() {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    const [p] = await sql`SELECT id FROM projects WHERE code = ${PROJECT}`;
    const [d] = await sql`SELECT d.id FROM documents d JOIN projects p ON p.tenant_id = d.tenant_id WHERE p.id = ${p!.id} LIMIT 1`;
    const [a] = await sql`SELECT id FROM activities WHERE project_id = ${p!.id} LIMIT 1`;
    const [r] = await sql`SELECT id FROM project_reports WHERE project_id = ${p!.id} LIMIT 1`;
    return { project: String(p!.id), document: d ? String(d.id) : null, activity: a ? String(a.id) : null, report: r ? String(r.id) : null };
  } finally { await sql.end(); }
}

async function axe(page: Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${url} — ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

test.describe("recette 7 — sécurité, accessibilité, isolation", () => {
  test("en-têtes de sécurité, vrai statut 404, santé, cron protégé", async ({ page, request }) => {
    const res = await request.get("/login");
    const h = res.headers();
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"]).toContain("object-src 'none'");
    // Audit 2026-12-12 : scripts autorisés par nonce uniquement (plus de 'unsafe-inline'), nonce différent à chaque requête
    const scriptSrc = /script-src ([^;]+)/.exec(h["content-security-policy"] ?? "")?.[1] ?? "";
    expect(scriptSrc).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect((await request.get("/login")).headers()["content-security-policy"]).not.toBe(h["content-security-policy"]);
    // La page s'hydrate sans violation CSP
    const violations: string[] = [];
    page.on("console", (m) => { if (/Content Security Policy|CSP/i.test(m.text())) violations.push(m.text()); });
    await page.goto("/login");
    await page.waitForLoadState("networkidle");
    expect(violations).toEqual([]);
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBeTruthy();
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    const health = await request.get("/api/health");
    expect(health.status()).toBe(200);
    // Audit 2026-12 : version en service exposée (commit, dernière migration appliquée = dernière livrée)
    const hv = await health.json();
    expect(hv.commit).toBeTruthy();
    expect(hv.migrations.applied).toMatch(/^\d{4}_.+\.sql$/);
    expect(hv.migrations.up_to_date).toBe(true);
    expect((await request.get("/api/cron/maintenance")).status()).toBe(401);
    expect((await request.get("/api/cron/mail", { headers: { authorization: "Bearer nimporte-quoi-de-long" } })).status()).toBe(401);

    await login(page, "admin@exemple.test");
    const nf = await page.goto("/projects/00000000-0000-4000-8000-000000000000");
    expect(nf!.status()).toBe(404);
    expect((await page.goto("/go/activity/00000000-0000-4000-8000-000000000000"))!.status()).toBe(404);
  });

  test("accessibilité : aucune violation grave ou critique (WCAG 2.1 AA) sur les pages clés", async ({ page }) => {
    test.setTimeout(180_000);
    const ids = await demoIds();
    const found: string[] = [];
    await page.context().clearCookies();
    found.push(...(await axe(page, "/login")));
    await login(page, "admin@exemple.test");
    for (const url of ["/today", "/today?vue=tout", "/projects?view=liste", "/business?view=pipeline", "/purchases?view=comparateur", "/finance?view=tresorerie", "/projects", `/projects/${ids.project}`, `/projects/${ids.project}?tab=journal`, `/projects/${ids.project}?tab=finances`,
      `/projects/${ids.project}?tab=documents`, "/business", "/business?layout=list", "/business?view=consultations", "/business?view=offres", "/finance", "/finance?view=synthese", "/finance?view=tva", "/purchases", "/purchases?view=commandes", "/purchases?view=fournisseurs", "/projects?view=journal", "/projects?view=actions", "/projects?view=risques", "/biomedical?view=qualification", "/resources?tab=documents", "/projects/planning", "/biomedical", "/biomedical?view=parc",
      `/biomedical/bases/${ids.project}`, `/biomedical/bases/${ids.project}?tab=planning`, `/biomedical/bases/${ids.project}?tab=demandes`,
      `/biomedical/bases/${ids.project}?tab=budget`, `/biomedical/bases/${ids.project}?tab=sites`, `/biomedical/bases/${ids.project}?tab=referentiels`, `/biomedical/bases/${ids.project}?tab=stock`, `/biomedical/bases/${ids.project}?tab=atelier`, `/biomedical/bases/${ids.project}?tab=documents`, "/inbox", "/inbox?view=a_traiter", "/today/agenda", "/resources", "/resources?tab=organizations", "/resources?tab=hr", "/search?q=bloc", "/assistant",
      "/field", "/settings", "/settings/members", "/settings/ai", "/settings/audit"]) {
      found.push(...(await axe(page, url)));
    }
    expect(found).toEqual([]);
  });

  test("clavier : lien d'évitement et navigation au clavier jusqu'au contenu", async ({ page }) => {
    await login(page, "cdp@exemple.test");
    await page.keyboard.press("Tab");
    const first = page.locator(":focus");
    await expect(first).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("main")).toBeVisible();
  });

  test("aujourd'hui : échéance commerciale proche affichée", async ({ page }) => {
    const id = Math.random().toString(36).slice(2, 7).toUpperCase();
    // J+3 dans le fuseau d'affichage (Europe/Paris, cf. playwright.config.ts), et non en UTC
    const parisToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
    const due = new Date(Date.parse(`${parisToday}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
    await login(page, "direction@exemple.test");
    await page.goto("/business");
    await page.getByRole("button", { name: "Nouvelle opportunité" }).click();
    await page.fill("#f-opportunity-title", `[FICTIF] Échéance ${id}`);
    await page.selectOption("#f-opportunity-legal_entity_id", { label: "DEMO-FR — [FICTIF] Démo Ingénierie France" });
    await page.selectOption("#f-opportunity-client_org_id", { index: 1 });
    await page.fill("#f-opportunity-currency", "EUR");
    await page.fill("#f-opportunity-deadline", due);
    await page.locator("dialog[open] button[type=submit]").click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.goto("/today?vue=tout");
    const sec = page.getByRole("heading", { name: /^Alertes/ }).locator("..");
    const li = sec.locator("li", { has: page.getByRole("link", { name: `[FICTIF] Échéance ${id}` }) });
    await expect(li.getByText(/Remise d'offre · .* · dans 3 j/)).toBeVisible();
    await li.getByRole("link").click();
    await expect(page.getByRole("heading", { name: `[FICTIF] Échéance ${id}` })).toBeVisible();
    // nettoyage : archivage pour ne pas encombrer les recettes suivantes
    const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    await sql`UPDATE opportunities SET archived_at = now() WHERE title = ${`[FICTIF] Échéance ${id}`}`.finally(() => sql.end());
  });

  test("isolation : un autre espace n'accède à rien de l'espace démo", async ({ page }) => {
    const ids = await demoIds();
    await login(page, "autre@exemple.test");
    expect((await page.goto(`/projects/${ids.project}`))!.status()).toBe(404);
    if (ids.activity) expect((await page.goto(`/go/activity/${ids.activity}`))!.status()).toBe(404);
    if (ids.report) expect((await page.goto(`/projects/${ids.project}/reports/${ids.report}`))!.status()).toBe(404);
    if (ids.document) expect((await page.request.get(`/documents/${ids.document}`)).status()).toBe(404);
    await page.goto("/search?q=bloc%20op%C3%A9ratoire");
    await expect(page.getByText(PROJECT)).toHaveCount(0);
    await page.goto("/projects?view=liste");
    await expect(page.getByText(PROJECT)).toHaveCount(0);
    const xlsx = await page.request.get("/finance/export?from=2000-01-01&to=2100-01-01");
    if (xlsx.status() === 200) expect((await xlsx.body()).includes(Buffer.from(PROJECT))).toBe(false);
    await page.goto("/assistant");
    await expect(page.getByText(PROJECT)).toHaveCount(0);
  });
});
