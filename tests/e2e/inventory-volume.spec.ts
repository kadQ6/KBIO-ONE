import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

/**
 * Volume : inventaire de 5 000 équipements [FICTIF] importé par l'interface (aperçu puis création), doublons détectés,
 * puis export XLSX et CSV complets. Durées mesurées et bornées (référence : poste de développement).
 */
const N = Number(process.env.VOLUME_ROWS ?? 5000);

test("gros inventaire : import XLSX de 5 000 lignes, doublons, export complet", async ({ page }) => {
  test.setTimeout(600_000);
  const { default: postgres } = await import("postgres");
  await import("dotenv/config");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const id = uniq();
  try {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Inventaire");
    ws.addRow(["Désignation", "Fabricant", "Modèle", "N° de série", "État", "Criticité"]);
    for (let i = 1; i <= N; i++) ws.addRow([`[FICTIF] Pousse-seringue ${id}`, "[FICTIF] FabriVol", `PS-${i % 7}`, `VOL-${id}-${String(i).padStart(5, "0")}`, i % 10 ? "En service" : "En panne", i % 3 ? "Moyenne" : "Haute"]);
    ws.addRow([`[FICTIF] Pousse-seringue ${id}`, "[FICTIF] FabriVol", "PS-1", `VOL-${id}-00001`, "En service", "Moyenne"]); // doublon dans le fichier
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    await login(page, "admin@exemple.test");
    await page.goto("/biomedical?view=parc");
    await page.getByRole("button", { name: "Importer un parc (XLSX/CSV)" }).click();
    await page.locator("dialog[open] input[type=file]").setInputFiles({ name: `inventaire-${id}.xlsx`, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer });
    let t0 = Date.now();
    await page.getByRole("button", { name: "Analyser le fichier" }).click();
    await expect(page.getByText(`Aperçu (${N + 1} équipement(s) détecté(s))`)).toBeVisible({ timeout: 120_000 });
    const tPreview = Date.now() - t0;
    t0 = Date.now();
    await page.locator("dialog[open] form button[type=submit]").click();
    await expect(page.getByRole("status").filter({ hasText: `${N} équipement(s) créé(s), 1 doublon(s) ignoré(s)` })).toBeVisible({ timeout: 300_000 });
    const tImport = Date.now() - t0;

    const [c] = await sql`SELECT count(*)::int AS n, count(DISTINCT code)::int AS codes FROM equipment WHERE serial_number LIKE ${`VOL-${id}-%`} AND archived_at IS NULL`;
    expect(c).toEqual({ n: N, codes: N });
    const [total] = await sql`SELECT count(*)::int AS n FROM equipment e JOIN memberships m ON m.tenant_id = e.tenant_id JOIN users u ON u.id = m.user_id
      WHERE u.email = 'admin@exemple.test' AND e.archived_at IS NULL`;

    // Ré-import du même fichier : tout est reconnu comme existant
    await page.goto("/biomedical?view=parc");
    await page.getByRole("button", { name: "Importer un parc (XLSX/CSV)" }).click();
    await page.locator("dialog[open] input[type=file]").setInputFiles({ name: `inventaire-${id}.xlsx`, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer });
    await page.getByRole("button", { name: "Analyser le fichier" }).click();
    await expect(page.getByText(`Aperçu (${N + 1} équipement(s) détecté(s))`)).toBeVisible({ timeout: 120_000 });
    await page.locator("dialog[open] form button[type=submit]").click();
    await expect(page.getByRole("status").filter({ hasText: `0 équipement(s) créé(s), ${N + 1} doublon(s) ignoré(s)` })).toBeVisible({ timeout: 300_000 });

    // Export complet : XLSX et CSV contiennent tout le parc visible, sans troncature silencieuse
    t0 = Date.now();
    const x = await page.request.get("/data/equipment?format=xlsx");
    const tExport = Date.now() - t0;
    expect(x.status()).toBe(200);
    const out = new ExcelJS.Workbook();
    await out.xlsx.load(Buffer.from(await x.body()) as unknown as ArrayBuffer);
    expect(out.worksheets[0]!.actualRowCount - 1).toBe(total!.n);
    expect(x.headers()["x-kbio-truncated"]).toBeUndefined();
    const csv = await page.request.get("/data/equipment?format=csv");
    expect((await csv.text()).split(`VOL-${id}-`).length - 1).toBe(N);

    console.log(`[volume] ${N} lignes — aperçu ${tPreview} ms, import ${tImport} ms, export XLSX ${tExport} ms (${total!.n} équipements visibles)`);
    expect(tImport).toBeLessThan(120_000);
    expect(tExport).toBeLessThan(30_000);
  } finally {
    await sql`UPDATE equipment SET archived_at = now() WHERE serial_number LIKE ${`VOL-${id}-%`} AND archived_at IS NULL`;
    await sql.end();
  }
});
