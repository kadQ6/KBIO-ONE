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
