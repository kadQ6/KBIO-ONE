import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/**
 * Parcours complet (2026-12-12) : commande envoyée → réception → entrée au parc sans ressaisie → cycle de vie
 * → facture conforme → contrôle à trois voies sans écart → cohérence des valeurs (parc = reçu × PU, facture = commande).
 * Données [FICTIF].
 */
test("achats → parc → finances : un seul flux, aucune ressaisie, valeurs cohérentes", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  let poId = "", project = "", line1 = "";
  try {
    await sql.begin(async (tx) => {
      const [u] = await tx`SELECT m.tenant_id, u.id AS uid FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test' LIMIT 1`;
      const tenant = u!.tenant_id as string;
      const [e] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${tenant} AND code = 'DEMO-FR'`;
      const [s] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Fournisseur parcours ${id}`}, '{fournisseur}') RETURNING id`;
      const [p] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, project_type, currency)
        VALUES (${tenant}, ${`PAR-${id}`}, ${`[FICTIF] Parcours achats ${id}`}, ${e!.id}, 'installation', 'EUR') RETURNING id`;
      project = p!.id as string;
      // Le technicien est membre de l'équipe projet : il voit le parc du projet (pas les achats)
      await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role)
        SELECT ${tenant}, ${project}, id, 'technicien' FROM users WHERE email = 'tech@exemple.test'`;
      const [po] = await tx`INSERT INTO purchase_orders (tenant_id, project_id, supplier_org_id, reference, currency, budget_category)
        VALUES (${tenant}, ${project}, ${s!.id}, ${`PO-PAR-${id}`}, 'EUR', 'equipement') RETURNING id`;
      poId = po!.id as string;
      const [l1] = await tx`INSERT INTO po_lines (tenant_id, po_id, line_no, reference, designation, quantity, unit_price, tax_pct)
        VALUES (${tenant}, ${poId}, 1, 'ECG-12', '[FICTIF] Électrocardiographe', 3, 2450.5, 20) RETURNING id`;
      line1 = l1!.id as string;
      await tx`SELECT set_config('app.user_id', ${u!.uid as string}, true), set_config('app.tenant_id', ${tenant}, true)`;
      await tx`UPDATE purchase_orders SET status = 'approuvee' WHERE id = ${poId}`;
      await tx`UPDATE purchase_orders SET status = 'envoyee', ordered_on = current_date - 10 WHERE id = ${poId}`;
      // Réception partielle : 2 unités sur 3
      await tx`INSERT INTO receipts (tenant_id, po_line_id, received_on, quantity) VALUES (${tenant}, ${line1}, current_date - 2, 2)`;
      const [inv] = await tx`INSERT INTO invoices (tenant_id, project_id, direction, org_id, po_id, number, issue_date, due_date, currency, amount_ht, status)
        VALUES (${tenant}, ${project}, 'fournisseur', ${s!.id}, ${poId}, ${`FF-PAR-${id}`}, current_date, current_date + 30, 'EUR', 4901, 'brouillon') RETURNING id`;
      await tx`INSERT INTO invoice_lines (tenant_id, invoice_id, position, reference, description, quantity, unit_price, po_line_id)
        VALUES (${tenant}, ${inv!.id}, 1, 'ECG 12', 'Électrocardiographe', 2, 2450.5, ${line1})`;
      await tx`UPDATE invoices SET status = 'validee' WHERE id = ${inv!.id}`;
    });

    await login(page, "admin@exemple.test");
    await page.goto(`/purchases/orders/${poId}`);
    // Contrôle à trois voies : facture = reçu = prix commandé
    await expect(page.locator("#commande-controle").locator("..")).toContainText("aucun écart");
    // Entrée au parc des 2 unités reçues, sans ressaisie
    const fleet = page.locator("#commande-parc").locator("..");
    await expect(fleet.locator("tr[data-line='1']")).toContainText("2");
    await fleet.getByRole("button", { name: "Ajouter au parc (2) — ligne 1" }).click();
    await expect(fleet.locator("tr[data-line='1'] a")).toHaveCount(2);
    await expect(fleet.getByRole("button", { name: /Ajouter au parc/ })).toHaveCount(0);
    // Audit 2026-12 : chaque unité rattachée à sa réception effective
    await expect(fleet.locator("tr[data-line='1'] [data-receipt=aucune]")).toHaveCount(0);
    await expect(fleet.locator("tr[data-line='1']")).toContainText("reçu le");

    // Fiche équipement : reprise de la commande, cycle de vie, origine
    await fleet.locator("tr[data-line='1'] a").first().click();
    await expect(page).toHaveURL(/\/biomedical\/equipment\//);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("[FICTIF] Électrocardiographe");
    await expect(page.locator("#cycle-de-vie li[data-stage=receptionne]")).toHaveAttribute("data-state", "current");
    await page.getByRole("link", { name: `Commande PO-PAR-${id}, ligne 1` }).click();
    await expect(page).toHaveURL(new RegExp(`/purchases/orders/${poId}`));

    // Cohérence : valeur au parc = unités reçues × PU ; jamais plus d'équipements que d'unités reçues (refus en base)
    const [v] = await sql`SELECT count(*)::int AS n, sum(acquisition_value)::text AS total, bool_and(project_id = ${project}) AS same_project,
        bool_and(status = 'en_stock') AS in_stock FROM equipment WHERE po_line_id = ${line1}`;
    expect(v).toMatchObject({ n: 2, total: "4901.00", same_project: true, in_stock: true });
    const [inv] = await sql`SELECT amount_ht::text AS ht FROM invoices WHERE po_id = ${poId} AND status = 'validee'`;
    expect(inv!.ht).toBe(v!.total);
    await expect(sql`INSERT INTO equipment (tenant_id, designation, po_line_id) SELECT tenant_id, 'surplus', id FROM po_lines WHERE id = ${line1}`)
      .rejects.toThrow(/plus d.équipements que d.unités reçues/);

    // Technicien (membre du projet, sans accès Achats) : la commande lui est invisible (RLS) ; la note de l'équipement garde sa référence
    await login(page, "tech@exemple.test");
    const [eq] = await sql`SELECT id FROM equipment WHERE po_line_id = ${line1} LIMIT 1`;
    await page.goto(`/biomedical/equipment/${eq!.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("[FICTIF] Électrocardiographe");
    // Audit 2026-12 : la note précise aussi la réception effective de l'unité
    await expect(page.getByText(new RegExp(`^Commande PO-PAR-${id} — réception du \\d{4}-\\d{2}-\\d{2}$`))).toBeVisible();
    await expect(page.getByRole("link", { name: `Commande PO-PAR-${id}, ligne 1` })).toHaveCount(0);
  } finally {
    if (line1) await sql`UPDATE equipment SET archived_at = now() WHERE po_line_id = ${line1}`;
    if (poId) await sql`UPDATE purchase_orders SET status = 'annulee' WHERE id = ${poId}`.catch(() => {});
    if (project) await sql`UPDATE projects SET archived_at = now() WHERE id = ${project}`;
    await sql.end();
  }
});
