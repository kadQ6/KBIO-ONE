import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/** Achats › contrôle à trois voies (2026-12-11) : écart de quantité, de prix et de référence ligne à ligne ; ligne de facture non rattachée. */
test("commande / réception / facture : écarts signalés sur la fiche commande et le tableau de bord Achats", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  let poId = "", project = "";
  try {
    await sql.begin(async (tx) => {
      const [u] = await tx`SELECT m.tenant_id, u.id AS uid FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test' LIMIT 1`;
      const tenant = u!.tenant_id as string;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND archived_at IS NULL ORDER BY code LIMIT 1`;
      const [s] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Fournisseur 3 voies ${id}`}, '{fournisseur}') RETURNING id`;
      const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency)
        VALUES (${tenant}, ${`TWM-${id}`}, ${`[FICTIF] Contrôle 3 voies ${id}`}, ${e!.id}, 'vente', 'EUR') RETURNING id`;
      project = p!.id as string;
      const [po] = await tx`INSERT INTO purchase_orders (tenant_id, project_id, supplier_org_id, reference, currency) VALUES (${tenant}, ${project}, ${s!.id}, ${`PO-TWM-${id}`}, 'EUR') RETURNING id`;
      poId = po!.id as string;
      const [l1] = await tx`INSERT INTO po_lines (tenant_id, po_id, line_no, reference, designation, quantity, unit_price) VALUES (${tenant}, ${poId}, 1, 'MX-450', '[FICTIF] Moniteur', 2, 1000) RETURNING id`;
      const [l2] = await tx`INSERT INTO po_lines (tenant_id, po_id, line_no, reference, designation, quantity, unit_price) VALUES (${tenant}, ${poId}, 2, 'CBL-10', '[FICTIF] Câbles', 10, 5) RETURNING id`;
      // Approbation : contexte applicatif de l'administrateur (déclencheur : direction / admin uniquement)
      await tx`SELECT set_config('app.user_id', ${u!.uid as string}, true), set_config('app.tenant_id', ${tenant}, true)`;
      await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${poId}`;
      await tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = current_date WHERE id = ${poId}`;
      await tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${tenant}, ${l1!.id}, current_date, 2), (${tenant}, ${l2!.id}, current_date, 4)`;
      const [inv] = await tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, po_id, number, issue_date, currency, amount_ht, status)
        VALUES (${tenant}, ${project}, 'fournisseur', ${s!.id}, ${poId}, ${`FF-TWM-${id}`}, current_date, 'EUR', 2280, 'brouillon') RETURNING id`;
      await tx`INSERT INTO invoice_lines (tenant_id, invoice_id, position, reference, description, quantity, unit_price, po_line_id) VALUES
        (${tenant}, ${inv!.id}, 1, 'mx 450', 'Moniteur', 2, 1100, ${l1!.id}),
        (${tenant}, ${inv!.id}, 2, 'CBL-10', 'Câbles', 6, 5, ${l2!.id}),
        (${tenant}, ${inv!.id}, 3, NULL, 'Frais de port', 1, 50, NULL)`;
      await tx`UPDATE invoices SET status = 'validee' WHERE id = ${inv!.id}`;
    });

    await login(page, "finance@exemple.test");
    await page.goto(`/purchases/orders/${poId}`);
    const card = page.locator("#commande-controle").locator("..");
    await expect(page.getByRole("heading", { name: "Contrôle commande / réception / facture" })).toBeVisible();
    await expect(card).toContainText("2 lignes en écart sur 2");
    await expect(card).toContainText("1 ligne de facture non rattachée");
    await expect(card.locator("tr[data-status=ecart]")).toHaveCount(2);
    await expect(card).toContainText(/Prix net facturé : 1\s100,00\s€/);
    await expect(card).toContainText("Facturé au-delà de la quantité reçue");
    await expect(card).toContainText("Frais de port");
    await expect(card).not.toContainText("Référence facturée"); // « mx 450 » = « MX-450 »

    await page.goto("/purchases");
    await expect(page.locator("#achats-controle")).toContainText(`PO-TWM-${id}`);

    // Technicien : pas d'accès aux achats
    await login(page, "tech@exemple.test");
    await page.goto(`/purchases/orders/${poId}`);
    await expect(page.getByText("Page introuvable.")).toBeVisible();
  } finally {
    if (poId) await sql`UPDATE purchase_orders SET status = 'annulee' WHERE id = ${poId}`.catch(() => {});
    if (project) await sql`UPDATE projects SET archived_at = now() WHERE id = ${project}`;
    await sql.end();
  }
});
