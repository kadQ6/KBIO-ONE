import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/** Finances › Prévisionnel (2026-12-11) : données [FICTIF] isolées dans une entité dédiée, filtre entité appliqué. */
test.describe("Finances : prévisionnel", () => {
  test("trésorerie 30/60/90 j, besoin de financement, ancienneté, concentration, hors budget ; technicien sans accès", async ({ page }) => {
    const { default: postgres } = await import("postgres");
    await import("dotenv/config");
    const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const id = uniq();
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    let entity = "";
    try {
      await sql.begin(async (tx) => {
        const [u] = await tx`SELECT m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'finance@exemple.test' LIMIT 1`;
        const tenant = u!.tenant_id as string;
        const [e] = await tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${tenant}, ${`PRV${id}`}, ${`[FICTIF] Prévisionnel ${id}`}, 'FR', 'EUR') RETURNING id`;
        entity = e!.id as string;
        const [client] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Client prév ${id}`}, '{client}') RETURNING id`;
        const [supplier] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Fournisseur prév ${id}`}, '{fournisseur}') RETURNING id`;
        const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency)
          VALUES (${tenant}, ${`PRV-${id}`}, ${`[FICTIF] Projet prévisionnel ${id}`}, ${entity}, 'vente', 'EUR') RETURNING id`;
        await tx`INSERT INTO bank_accounts (tenant_id, legal_entity_id, name, currency, opening_date, opening_balance) VALUES (${tenant}, ${entity}, ${`[FICTIF] Banque ${id}`}, 'EUR', ${day(-5)}, 10000)`;
        // Facture fournisseur 20 000 TTC à J+10, facture client 6 000 TTC à J+45
        await tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, number, issue_date, due_date, currency, amount_ht, status)
          VALUES (${tenant}, ${p!.id}, 'fournisseur', ${supplier!.id}, ${`FF-${id}`}, ${day(-1)}, ${day(10)}, 'EUR', 20000, 'validee')`;
        await tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, number, issue_date, due_date, currency, amount_ht, status)
          VALUES (${tenant}, ${p!.id}, 'client', ${client!.id}, ${`FC-${id}-1`}, ${day(-1)}, ${day(45)}, 'EUR', 6000, 'validee')`;
        // Commande envoyée sans budget validé : engagement hors budget
        const [po] = await tx`INSERT INTO purchase_orders (tenant_id, project_id, supplier_org_id, reference, currency, budget_category, status, ordered_on)
          VALUES (${tenant}, ${p!.id}, ${supplier!.id}, ${`PO-PRV-${id}`}, 'EUR', 'equipement', 'demande', ${day(-2)}) RETURNING id`;
        await tx`INSERT INTO po_lines (tenant_id, po_id, line_no, designation, quantity, unit_price) VALUES (${tenant}, ${po!.id}, 1, '[FICTIF] Moniteur', 1, 3000)`;
        const [adm] = await tx`SELECT id FROM users WHERE email = 'admin@exemple.test'`;
        await tx`SELECT set_config('app.user_id', ${adm!.id as string}, true), set_config('app.tenant_id', ${tenant}, true)`;
        await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${po!.id}`;
      });

      await login(page, "finance@exemple.test");
      await page.goto(`/finance?view=previsionnel&entity=${entity}`);
      await expect(page.getByRole("link", { name: "Projection contractuelle", exact: true })).toHaveAttribute("aria-current", "page");
      // Audit 2026-12 : qualifiée de projection contractuelle, hors opportunités et scénarios
      await expect(page.getByText(/Hors opportunités commerciales, hors scénarios/)).toBeVisible();
      const cash = page.locator("#tresorerie-previsionnelle");
      await expect(cash.getByText(/^10\s000\s€$/).first()).toBeVisible();
      // J+30 : 10 000 − 20 000 = −10 000 ; J+60 et J+90 : + 6 000 = −4 000 (échues : couvert par les tests unitaires)
      await expect(cash.getByText(/^-10\s000\s€$/)).toBeVisible();
      await expect(cash.getByText(/^-4\s000\s€$/)).toHaveCount(2);
      await expect(cash.getByText("Solde négatif").first()).toBeVisible();
      await expect(cash).toContainText(/3\s000\s€ de commandes engagées/);

      // Besoin : 0 + 6 000 − 20 000 − 3 000 (commande non reçue) = −17 000
      await expect(page.locator("#besoin-financement")).toContainText(`PRV-${id}`);
      await expect(page.locator("#besoin-financement")).toContainText(/17\s000\s€/);
      await expect(page.locator("#creances-anciennete")).toContainText(/6\s000\s€/);
      await expect(page.locator("#concentration")).toContainText(`[FICTIF] Client prév ${id}`);
      await expect(page.locator("#concentration")).toContainText(/représente 100\s%/);
      await expect(page.locator("#hors-budget")).toContainText("aucun budget validé");
      await expect(page.locator("#hors-budget")).toContainText(/3\s000\s€/);
      await expect(page.locator("#rh-previsionnel")).toBeVisible();

      await login(page, "tech@exemple.test");
      await page.goto("/finance?view=previsionnel");
      await expect(page.getByText("Page introuvable.")).toBeVisible();
    } finally {
      if (entity) await sql`UPDATE projects SET archived_at = now() WHERE legal_entity_id = ${entity}`;
      if (entity) await sql`UPDATE bank_accounts SET archived_at = now() WHERE legal_entity_id = ${entity}`;
      await sql.end();
    }
  });
});
