import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("navigation mobile et Aujourd'hui", async ({ page }) => {
  await login(page, "cdp@exemple.test");
  const nav = page.locator("nav[aria-label='Navigation principale']").last();
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name: "Projets" }).click();
  await expect(page).toHaveURL(/\/projects/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});
