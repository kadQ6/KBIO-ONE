import { expect, type Page } from "@playwright/test";

export const PASSWORD = process.env.SEED_PASSWORD ?? "Demo-kbio-2026";

export async function login(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL("**/today");
}

export const uniq = () => Math.random().toString(36).slice(2, 7).toUpperCase();

export async function createOrg(page: Page, name: string, kind: "Fournisseur" | "Hôpital") {
  await page.goto("/resources?tab=organizations&reset=1");
  await page.getByRole("button", { name: "Nouvelle organisation" }).click();
  await page.fill("#f-organization-name", name);
  await page.getByLabel(kind, { exact: true }).check();
  await page.locator("dialog[open] button[type=submit]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.goto(`/resources?tab=organizations&q=${encodeURIComponent(name)}`);
  await expect(page.getByRole("button", { name })).toBeVisible();
}

/** Nettoyage de fin de recette : clôt les risques [test] créés, pour ne pas évincer ceux des recettes suivantes dans Aujourd'hui. */
export async function closeRisks(titles: string[]) {
  if (!titles.length) return;
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try { await sql`UPDATE risks SET status = 'clos' WHERE title = ANY(${titles}) AND status <> 'clos'`; } finally { await sql.end(); }
}
