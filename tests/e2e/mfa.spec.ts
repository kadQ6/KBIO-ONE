import { expect, test, type Page } from "@playwright/test";
import { base32Decode, hotp, stepAt } from "../../src/lib/auth/totp";
import { login, PASSWORD, uniq } from "./helpers";

/** Double authentification TOTP : enrôlement, connexion en deux étapes, rejeu refusé, code de secours à usage unique, réinitialisation admin. */
test("MFA : enrôlement, connexion avec code, code de secours, réinitialisation par l'administrateur", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const email = `mfa-${uniq().toLowerCase()}@exemple.test`;
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.password_hash, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const [u] = await tx`INSERT INTO users (email, full_name, password_hash) VALUES (${email}, '[FICTIF] Utilisateur MFA', ${a!.password_hash}) RETURNING id`;
      await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${a!.tenant_id}, ${u!.id}, 'lecture')`;
    });
    const signIn = async (p: Page) => {
      await p.context().clearCookies();
      await p.goto("/login");
      await p.fill("#email", email);
      await p.fill("#password", PASSWORD);
      await p.click("button[type=submit]");
    };

    // Enrôlement depuis le menu utilisateur
    await login(page, email);
    await page.goto("/account/security");
    await expect(page.locator("[data-mfa]")).toHaveAttribute("data-mfa", "off");
    await page.getByRole("button", { name: "Activer la double authentification" }).click();
    const secret = (await page.locator("#mfa-secret").textContent())!.trim();
    const key = base32Decode(secret);
    await page.getByRole("textbox", { name: "Code" }).fill("000000");
    await page.getByRole("button", { name: "Confirmer et activer" }).click();
    await expect(page.locator("main form [role=alert]")).toContainText("Code incorrect");
    await page.getByRole("textbox", { name: "Code" }).fill(hotp(key, stepAt(Date.now())));
    await page.getByRole("button", { name: "Confirmer et activer" }).click();
    const codes = (await page.locator("#codes-secours pre").textContent())!.trim().split("\n");
    expect(codes).toHaveLength(10);
    const [row] = await sql`SELECT secret_enc, cardinality(recovery_hashes) AS n FROM user_mfa m JOIN users u ON u.id = m.user_id WHERE u.email = ${email}`;
    expect(String(row!.secret_enc)).not.toContain(secret); // chiffré en base
    expect(row!.n).toBe(10);

    // Audit 2026-12 : session ancienne (> 10 min) → mot de passe exigé avant toute modification de la double authentification
    await sql`UPDATE sessions SET authenticated_at = now() - interval '1 hour' WHERE user_id = (SELECT id FROM users WHERE email = ${email})`;
    await page.goto("/account/security");
    await expect(page.locator("form[data-reauth]")).toBeVisible();
    await expect(page.getByRole("button", { name: "Générer de nouveaux codes de secours" })).toHaveCount(0);
    await page.fill("#reauth-password", PASSWORD);
    await page.getByRole("button", { name: "Confirmer mon identité" }).click();
    await expect(page.locator("form[data-reauth]")).toHaveCount(0);

    // Connexion : mot de passe puis code ; le code déjà utilisé est refusé (rejeu)
    await signIn(page);
    await page.waitForURL("**/login/mfa");
    await page.fill("#code", hotp(key, stepAt(Date.now())));
    await page.click("button[type=submit]");
    await expect(page.locator("main form [role=alert]")).toContainText("Code incorrect");
    await page.fill("#code", hotp(key, stepAt(Date.now()) + 1));
    await page.click("button[type=submit]");
    await page.waitForURL("**/today");

    // Code de secours : accepté une fois, refusé ensuite
    await signIn(page);
    await page.waitForURL("**/login/mfa");
    await page.fill("#code", codes[0]!);
    await page.click("button[type=submit]");
    await page.waitForURL("**/today");
    await signIn(page);
    await page.waitForURL("**/login/mfa");
    await page.fill("#code", codes[0]!);
    await page.click("button[type=submit]");
    await expect(page.locator("main form [role=alert]")).toContainText("Code incorrect");
    // Sans le second facteur, aucune page n'est accessible
    await page.goto("/today");
    await page.waitForURL("**/login");

    // Administrateur : statut visible, réinitialisation (appareil perdu)
    await login(page, "admin@exemple.test");
    await page.goto("/settings/members");
    const r = page.locator("tr", { hasText: email });
    await expect(r.locator("[data-mfa]")).toHaveAttribute("data-mfa", "on");
    page.once("dialog", (d) => d.accept());
    await r.getByRole("button", { name: "Réinitialiser" }).click();
    await expect(r.locator("[data-mfa]")).toHaveAttribute("data-mfa", "off");
    await login(page, email); // connexion directe de nouveau (mot de passe seul)
  } finally {
    await sql`UPDATE users SET is_active = false WHERE email = ${email}`;
    await sql.end();
  }
});
