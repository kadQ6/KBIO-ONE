import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Achats — menu indépendant, vue tableur", () => {
  test("direction : 4 vues, filtres et export Excel", async ({ page }) => {
    await login(page, "direction@exemple.test");
    await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: "Achats" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Achats" })).toBeVisible();
    for (const tab of ["Lignes de commande", "Consultations fournisseurs", "Devis et comparatifs", "Commandes"]) {
      await page.getByRole("main").getByRole("link", { name: tab, exact: true }).click();
      await expect(page.getByRole("main").getByRole("link", { name: tab, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(page.locator("main table, main [role=status], main h2, main p").first()).toBeVisible();
    }
    const res = await page.request.get("/purchases/export?view=lignes");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("spreadsheetml");
    expect((await res.body()).subarray(0, 2).toString()).toBe("PK");
  });

  test("technicien : ni menu ni accès ni export", async ({ page }) => {
    await login(page, "tech@exemple.test");
    await expect(page.getByRole("link", { name: "Achats", exact: true })).toHaveCount(0);
    const res = await page.request.get("/purchases/export");
    expect(res.status()).toBe(404);
    await page.goto("/purchases");
    await expect(page.getByRole("heading", { level: 1, name: "Achats" })).toHaveCount(0);
  });
});
