import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/** K'Inbox › issues (2026-12-11) : proposition, champs préremplis, création après validation, plus de double saisie. Données [FICTIF]. */
test("facture à traiter (finance) puis nouveau prospect (chef de projet) créés depuis la K'Inbox", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  const ids: Record<string, string> = {};
  try {
    await sql.begin(async (tx) => {
      const [f] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'finance@exemple.test'`;
      const [c] = await tx`SELECT id FROM users WHERE email = 'cdp@exemple.test'`;
      const tenant = f!.tenant_id as string;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND archived_at IS NULL ORDER BY code LIMIT 1`;
      const [s] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Fournisseur inbox ${id}`}, '{fournisseur}') RETURNING id`;
      const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency)
        VALUES (${tenant}, ${`INB-${id}`}, ${`[FICTIF] Projet inbox ${id}`}, ${e!.id}, 'vente', 'EUR') RETURNING id`;
      ids.project = p!.id as string; ids.supplier = s!.id as string;
      const item = async (owner: string, subject: string, body: string) => {
        const [r] = await tx`INSERT INTO inbox_items (tenant_id, owner_id, source, content_hash, subject, body_text)
          VALUES (${tenant}, ${owner}, 'texte', ${createHash("sha256").update(`${id}${subject}`).digest("hex")}, ${subject}, ${body}) RETURNING id`;
        return r!.id as string;
      };
      ids.invoice = await item(f!.id as string, `Facture FA-${id}`, `Bonjour,\nveuillez trouver notre facture.\nTotal HT 1 000,00 €\nTVA 20 % : 200,00 €\nTotal TTC : 1 200,00 €\nDate : 05/12/2026`);
      ids.prospect = await item(c!.id as string, `Avis d'appel d'offres ${id} — équipement imagerie`, "Consultation ouverte, date limite au 31/01/2027.");
    });

    // Finance : facture proposée, prospect indisponible (droits Business), champs préremplis
    await login(page, "finance@exemple.test");
    await page.goto(`/inbox/${ids.invoice}`);
    const card = page.locator("#issue");
    await expect(card.getByText("Facture à traiter").first()).toBeVisible();
    await expect(card.getByRole("radio", { name: /Nouveau prospect/ })).toBeDisabled();
    await expect(card.getByRole("radio", { name: /Facture à traiter/ })).toBeChecked();
    await expect(page.locator("#outcome-number")).toHaveValue(`FA-${id}`);
    await expect(page.locator("#outcome-amount_ht")).toHaveValue("1000.00");
    await expect(page.locator("#outcome-tax_amount")).toHaveValue("200.00");
    await expect(page.locator("#outcome-issue_date")).toHaveValue("2026-12-05");
    await page.locator("#outcome-project_id").selectOption(ids.project!);
    await page.locator("#outcome-org_id").selectOption(ids.supplier!);
    await card.getByRole("button", { name: "Créer la facture (brouillon)" }).click();
    await expect(card).toContainText("Facture fournisseur créée en brouillon");
    await card.getByRole("link", { name: "Ouvrir la fiche" }).first().click();
    await page.waitForURL(/\/finance\/invoices\//);
    await expect(page.getByText(`FA-${id}`).first()).toBeVisible();
    // Plusieurs traitements par élément, même type compris (audit 2026-12) : la facture reste proposée, une dépense peut s'ajouter
    await page.goto(`/inbox/${ids.invoice}`);
    await expect(card.locator("[data-outcome=facture]")).toContainText("Facture fournisseur créée en brouillon");
    await expect(card.getByRole("radio", { name: /Facture à traiter/ })).toBeEnabled();
    await card.getByRole("radio", { name: /Dépense et justificatif/ }).check();
    await page.locator("#outcome-project_id").selectOption(ids.project!);
    await card.getByRole("button", { name: "Créer la note de frais" }).click();
    await expect(card.locator("[data-outcome=depense]")).toContainText("Note de frais créée");
    await expect(card.locator("[data-outcome]")).toHaveCount(2);
    const [st] = await sql`SELECT i.status, i.created_kind, (SELECT count(*)::int FROM inbox_outcomes o WHERE o.inbox_item_id = i.id) AS n FROM inbox_items i WHERE i.id = ${ids.invoice!}`;
    expect(st).toMatchObject({ status: "traite", created_kind: "invoice", n: 2 });

    // Chef de projet : prospect proposé → opportunité créée
    await login(page, "cdp@exemple.test");
    await page.goto(`/inbox/${ids.prospect}`);
    const c2 = page.locator("#issue");
    await expect(c2.getByRole("radio", { name: /Nouveau prospect/ })).toBeChecked();
    await page.locator("#outcome-legal_entity_id").selectOption({ index: 1 });
    await c2.getByRole("button", { name: "Créer l'opportunité" }).click();
    await expect(c2).toContainText("Opportunité créée.");
    await c2.getByRole("link", { name: "Ouvrir la fiche" }).first().click();
    await expect(page.getByRole("heading", { name: new RegExp(`Avis d'appel d'offres ${id}`) })).toBeVisible();
    await page.goto("/inbox?view=traite");
    await expect(page.getByRole("link", { name: new RegExp(`Avis d'appel d'offres ${id}`) })).toBeVisible();
  } finally {
    if (ids.project) await sql`UPDATE projects SET archived_at = now() WHERE id = ${ids.project}`;
    await sql`UPDATE opportunities SET archived_at = now() WHERE title LIKE ${`Avis d'appel d'offres ${id}%`}`;
    await sql.end();
  }
});
