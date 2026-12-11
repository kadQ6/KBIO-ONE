import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/** Fiche organisation 360° étendue (2026-12-11) : garanties (parc et fabricant) et échanges. Données [FICTIF]. */
test("fiche 360° : garanties du parc et du fabricant, échanges K'Inbox", async ({ page }) => {
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  let org = "";
  try {
    await sql.begin(async (tx) => {
      const [a] = await tx`SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = 'admin@exemple.test'`;
      const tenant = a!.tenant_id as string;
      const name = `[FICTIF] NOVA ${id}`;
      const [o] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${name}, '{fournisseur,fabricant}') RETURNING id`;
      org = o!.id as string;
      const [h] = await tx`INSERT INTO organizations (tenant_id, name, kinds) VALUES (${tenant}, ${`[FICTIF] Hôpital ${id}`}, '{hopital}') RETURNING id`;
      // Matériel du fabricant installé chez un client : garantie visible depuis la fiche fournisseur
      await tx`INSERT INTO equipment (tenant_id, code, designation, manufacturer, organization_id, warranty_end)
        VALUES (${tenant}, ${`EQ-N${id}`}, '[FICTIF] Centrale de traitement d''air', ${name}, ${h!.id}, current_date + 60)`;
      await tx`INSERT INTO inbox_items (tenant_id, owner_id, source, content_hash, subject, organization_id)
        VALUES (${tenant}, ${a!.id}, 'texte', ${createHash("sha256").update(`org360${id}`).digest("hex")}, ${`Offre maintenance ${id}`}, ${org})`;
    });
    await login(page, "admin@exemple.test");
    await page.goto(`/resources/organizations/${org}`);
    const w = page.locator("#org-garanties");
    await expect(w).toContainText(`EQ-N${id}`);
    await expect(w).toContainText("par fabricant");
    await expect(w).toContainText(/\(60 j\)/);
    await expect(page.locator("#org-echanges")).toContainText(`Offre maintenance ${id}`);
  } finally {
    if (org) await sql`UPDATE equipment SET archived_at = now() WHERE code = ${`EQ-N${id}`}`;
    await sql.end();
  }
});
