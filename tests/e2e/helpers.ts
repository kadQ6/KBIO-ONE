import type { Page } from "@playwright/test";

export const PASSWORD = process.env.SEED_PASSWORD ?? "Demo-kbio-2026";

export async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL("**/today");
}

export const uniq = () => Math.random().toString(36).slice(2, 7).toUpperCase();
