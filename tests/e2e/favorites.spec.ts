import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

test.describe("favoris et vues enregistrées", () => {
  test("étoile sur un projet → Aujourd'hui → retrait ; vue de liste enregistrée, rappelée, supprimée", async ({ page }) => {
    page.on("dialog", (d) => void d.accept());
    const id = uniq();
    await login(page, "cdp@exemple.test");
    await page.goto("/projects?q=bloc%20op%C3%A9ratoire");
    await page.getByRole("link", { name: "DEMO-DJ-2026-001" }).click();
    const star = page.getByRole("button", { name: /favori/i });
    if ((await star.getAttribute("aria-pressed")) === "true") { await star.click(); await expect(star).toHaveAttribute("aria-pressed", "false"); }
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await page.goto("/today?vue=tout");
    const fav = page.getByRole("heading", { name: /Mes favoris/ }).locator("..");
    await expect(fav.getByRole("link", { name: /DEMO-DJ-2026-001/ })).toBeVisible();
    await fav.getByRole("link", { name: /DEMO-DJ-2026-001/ }).click();
    await page.getByRole("button", { name: /favori/i }).click();
    await expect(page.getByRole("button", { name: /favori/i })).toHaveAttribute("aria-pressed", "false");
    await page.goto("/today?vue=tout");
    await expect(fav.getByRole("link", { name: /DEMO-DJ-2026-001/ })).toHaveCount(0);

    // Vue enregistrée
    await page.goto("/projects?reset=1");
    await expect(page.getByRole("button", { name: "Enregistrer la vue" })).toBeDisabled();
    await page.selectOption("select[name=status]", "actif");
    await page.getByRole("button", { name: "Appliquer" }).click();
    await page.waitForURL(/status=actif/);
    await page.getByRole("button", { name: "Enregistrer la vue" }).click();
    await page.getByLabel("Nom de la vue").fill(`En cours ${id}`);
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    const chip = page.getByRole("link", { name: `En cours ${id}` });
    await expect(chip).toHaveAttribute("aria-current", "true");
    await page.goto("/projects?reset=1");
    await expect(page.locator("select[name=status]")).toHaveValue("");
    await page.getByRole("link", { name: `En cours ${id}` }).click();
    await page.waitForURL(/status=actif/);
    await expect(page.locator("select[name=status]")).toHaveValue("actif");
    // privée : invisible pour un autre utilisateur
    await login(page, "direction@exemple.test");
    await page.goto("/projects?view=liste");
    await expect(page.getByRole("link", { name: `En cours ${id}` })).toHaveCount(0);
    await login(page, "cdp@exemple.test");
    await page.goto("/projects?reset=1");
    await page.getByRole("button", { name: `Supprimer la vue En cours ${id}` }).click();
    await expect(page.getByRole("link", { name: `En cours ${id}` })).toHaveCount(0);
  });
});
