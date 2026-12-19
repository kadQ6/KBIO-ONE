import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tx } from "../../src/lib/db/context";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

vi.mock("server-only", () => ({}));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "kbio-inbox-"));
process.env.CONNECTOR_SECRET_KEY = randomBytes(32).toString("base64");
const svc = await import("../../src/lib/connectors/inbox-service");

let f: Fixture;
let cdp: string, project: string, code: string;
const A = <T,>(u: string, fn: (tx: Tx) => Promise<T>) => asUser(u, f.tenantA, fn);
const ctx = (u: string) => ({ userId: u, tenantId: f.tenantA });
const PDF = Buffer.from("%PDF-1.4\n% [FICTIF] facture\n%%EOF\n");

beforeAll(async () => {
  f = await createFixture();
  project = randomUUID();
  code = `KFR-2026-I${Math.floor(Math.random() * 90 + 10)}`;
  cdp = await asSystem(async (tx) => {
    const [u] = await tx`INSERT INTO users (email, full_name) VALUES (${`cdp-${randomUUID()}@exemple.test`}, 'cdp') RETURNING id`;
    await tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${f.tenantA}, ${u!.id}, 'chef_projet')`;
    await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, manager_id)
             VALUES (${project}, ${f.tenantA}, ${code}, 'Projet inbox', ${f.entityA}, 'installation', 'EUR', ${u!.id})`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${f.tenantA}, ${project}, ${f.users.techA}, 'technicien')`;
    return u!.id as string;
  });
});
afterAll(async () => { await sql.end(); });

describe("K'Inbox", () => {
  let item: string;
  it("fichier déposé : suggestion par code projet, original conservé, ré-import sans doublon", async () => {
    const r = await A(cdp, async (tx) => svc.ingestFile(tx, ctx(cdp), PDF, `Facture ${code}.pdf`, await svc.loadSuggestRefs(tx)));
    expect(r.status).toBe("created");
    item = (r as { id: string }).id;
    const again = await A(cdp, async (tx) => svc.ingestFile(tx, ctx(cdp), PDF, "autre-nom.pdf", await svc.loadSuggestRefs(tx)));
    expect(again).toEqual({ status: "duplicate", id: item });
    const [row] = await A(cdp, (tx) => tx`SELECT suggestion, status FROM inbox_items WHERE id = ${item}`);
    expect(row!.suggestion.projects[0]).toMatchObject({ id: project, reasons: [{ kind: "code", value: code }] });
    expect(row!.suggestion.confidence).toBe("haute");
    const docs = await A(cdp, (tx) => tx`SELECT d.sha256 FROM inbox_attachments a JOIN documents d ON d.id = a.document_id WHERE a.inbox_item_id = ${item} AND a.is_original`);
    expect(docs).toHaveLength(1);
  });

  it("refuse un type non accepté", async () => {
    const r = await A(cdp, async (tx) => svc.ingestFile(tx, ctx(cdp), Buffer.from("MZ\x90\x00binaire"), "x.exe", await svc.loadSuggestRefs(tx)));
    expect(r).toEqual({ status: "skipped", reason: "badFile" });
  });

  it("privé avant rattachement : ni autre utilisateur ni autre tenant", async () => {
    expect(await A(f.users.techA, (tx) => tx`SELECT id FROM inbox_items WHERE id = ${item}`)).toHaveLength(0);
    expect(await A(f.users.adminA, (tx) => tx`SELECT id FROM inbox_items WHERE id = ${item}`)).toHaveLength(0);
    expect(await asUser(f.users.adminB, f.tenantB, (tx) => tx`SELECT id FROM inbox_items WHERE id = ${item}`)).toHaveLength(0);
  });

  it("rattachement : projet modifiable requis, puis visible par l'équipe projet avec l'original", async () => {
    const other = randomUUID();
    await asSystem((tx) => tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
      VALUES (${other}, ${f.tenantA}, ${`KFR-2026-J${Math.floor(Math.random() * 90 + 10)}`}, 'Autre', ${f.entityA}, 'audit', 'EUR')`);
    await expect(A(cdp, (tx) => tx`UPDATE inbox_items SET status = 'rattache', project_id = ${other} WHERE id = ${item}`)).rejects.toThrow();
    await A(cdp, (tx) => tx`UPDATE inbox_items SET status = 'rattache', project_id = ${project} WHERE id = ${item}`);
    const [row] = await A(f.users.techA, (tx) => tx`SELECT processed_by FROM inbox_items WHERE id = ${item}`);
    expect(row!.processed_by).toBe(cdp);
    const docs = await A(f.users.techA, (tx) => tx`SELECT d.id FROM inbox_attachments a JOIN documents d ON d.id = a.document_id WHERE a.inbox_item_id = ${item}`);
    expect(docs).toHaveLength(1);
    // le membre du projet lit mais ne modifie pas l'élément d'un autre
    expect((await A(f.users.techA, (tx) => tx`UPDATE inbox_items SET status = 'ignore' WHERE id = ${item}`)).count).toBe(0);
  });

  it("provenance non modifiable", async () => {
    await expect(A(cdp, (tx) => tx`UPDATE inbox_items SET content_hash = ${"0".repeat(64)} WHERE id = ${item}`)).rejects.toThrow(/Provenance/);
  });

  it("note texte idempotente (espaces normalisés)", async () => {
    const a = await A(cdp, async (tx) => svc.ingestText(tx, ctx(cdp), "Appel client\nlivraison  prévue", await svc.loadSuggestRefs(tx)));
    const b = await A(cdp, async (tx) => svc.ingestText(tx, ctx(cdp), "Appel client livraison prévue ", await svc.loadSuggestRefs(tx)));
    expect(a.status).toBe("created");
    expect(b).toEqual({ status: "duplicate", id: (a as { id: string }).id });
  });

  it("email .eml déposé : expéditeur, pièces jointes, original", async () => {
    const eml = [
      "From: Dr X <dr.x@hopital.test>", "To: cdp@exemple.test", `Subject: Réception ${code}`, "Message-ID: <m1@hopital.test>",
      "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b"', "", "--b", "Content-Type: text/plain; charset=utf-8", "",
      "Bonjour, ci-joint le PV.", "--b", 'Content-Type: application/pdf; name="pv.pdf"', 'Content-Disposition: attachment; filename="pv.pdf"',
      "Content-Transfer-Encoding: base64", "", PDF.toString("base64"), "--b",
      'Content-Type: application/octet-stream; name="virus.exe"', 'Content-Disposition: attachment; filename="virus.exe"', "Content-Transfer-Encoding: base64", "",
      Buffer.from("MZ binaire").toString("base64"), "--b--", "",
    ].join("\r\n");
    const r = await A(cdp, async (tx) => svc.ingestFile(tx, ctx(cdp), Buffer.from(eml), "message.eml", await svc.loadSuggestRefs(tx)));
    expect(r.status).toBe("created");
    const id = (r as { id: string }).id;
    const [row] = await A(cdp, (tx) => tx`SELECT source, sender_email, subject, suggestion FROM inbox_items WHERE id = ${id}`);
    expect(row).toMatchObject({ source: "email", sender_email: "dr.x@hopital.test", subject: `Réception ${code}` });
    expect(row!.suggestion.ignored_attachments).toEqual(["virus.exe"]);
    const att = await A(cdp, (tx) => tx`SELECT filename, is_original FROM inbox_attachments WHERE inbox_item_id = ${id} ORDER BY is_original DESC`);
    expect(att.map((a) => a.is_original)).toEqual([true, false]);
  });

  it("liens externes : projet requis, https seulement, sans doublon", async () => {
    await A(cdp, (tx) => tx`INSERT INTO external_links (tenant_id, project_id, provider, url, title) VALUES (${f.tenantA}, ${project}, 'drive', 'https://drive.google.com/x', 'Dossier')`);
    await expect(A(cdp, (tx) => tx`INSERT INTO external_links (tenant_id, project_id, provider, url, title) VALUES (${f.tenantA}, ${project}, 'drive', 'https://drive.google.com/x', 'Doublon')`)).rejects.toThrow();
    await expect(A(cdp, (tx) => tx`INSERT INTO external_links (tenant_id, project_id, provider, url, title) VALUES (${f.tenantA}, ${project}, 'autre', 'javascript:alert(1)', 'x')`)).rejects.toThrow();
    expect(await A(f.users.financeA, (tx) => tx`SELECT id FROM external_links WHERE project_id = ${project}`)).toHaveLength(1); // lecture globale finance
    await expect(A(f.users.financeA, (tx) => tx`INSERT INTO external_links (tenant_id, project_id, provider, url, title) VALUES (${f.tenantA}, ${project}, 'autre', 'https://x.test', 'x')`)).rejects.toThrow();
  });

  it("brouillons d'email : privés, figés pendant et après l'envoi", async () => {
    const d = randomUUID();
    await A(cdp, (tx) => tx`INSERT INTO email_drafts (id, tenant_id, to_addrs, subject, body) VALUES (${d}, ${f.tenantA}, ${["a@b.test"]}, 'Objet', 'Corps')`);
    expect(await A(f.users.adminA, (tx) => tx`SELECT id FROM email_drafts WHERE id = ${d}`)).toHaveLength(0);
    await A(cdp, (tx) => tx`UPDATE email_drafts SET status = 'envoi' WHERE id = ${d}`);
    await expect(A(cdp, (tx) => tx`UPDATE email_drafts SET body = 'modifié' WHERE id = ${d}`)).rejects.toThrow();
    await A(cdp, (tx) => tx`UPDATE email_drafts SET status = 'envoye' WHERE id = ${d}`);
    await expect(A(cdp, (tx) => tx`UPDATE email_drafts SET status = 'brouillon' WHERE id = ${d}`)).rejects.toThrow(/envoyé/);
    await expect(A(cdp, (tx) => tx`DELETE FROM email_drafts WHERE id = ${d}`)).rejects.toThrow(/envoyé/);
  });

  it("secrets de connexion inaccessibles au rôle applicatif", async () => {
    await expect(A(cdp, (tx) => tx`SELECT * FROM connection_secrets`)).rejects.toThrow(/permission/);
  });
  it("plusieurs traitements par élément, même type compris (audit 2026-12) : dédoublonnage par envoi, insertion réservée au propriétaire", async () => {
    const [it0] = await A(cdp, (tx) => tx`INSERT INTO inbox_items (tenant_id, owner_id, source, content_hash, subject)
      VALUES (${f.tenantA}, ${cdp}, 'texte', ${randomUUID().replace(/-/g, "").padEnd(64, "0")}, '[FICTIF] multi') RETURNING id`);
    const add = (u: string, outcome: string, kind: string, token = randomUUID()) => A(u, (tx) => tx`INSERT INTO inbox_outcomes (tenant_id, inbox_item_id, outcome, created_kind, created_id, client_token)
      VALUES (${f.tenantA}, ${it0!.id}, ${outcome}, ${kind}, ${randomUUID()}, ${token})`);
    const t1 = randomUUID();
    await add(cdp, "facture", "invoice", t1);
    await add(cdp, "action_projet", "action");
    // Seconde facture du même message : acceptée ; renvoi du même formulaire (même jeton) : refusé
    await add(cdp, "facture", "invoice");
    await expect(add(cdp, "facture", "invoice", t1)).rejects.toThrow(/duplicate|unique/);
    await expect(add(f.users.adminA, "depense", "expense")).rejects.toThrow(/row-level security/);
    expect(await A(cdp, (tx) => tx`SELECT outcome FROM inbox_outcomes WHERE inbox_item_id = ${it0!.id} ORDER BY outcome`)).toEqual([{ outcome: "action_projet" }, { outcome: "facture" }, { outcome: "facture" }]);
    expect(await A(f.users.adminA, (tx) => tx`SELECT 1 FROM inbox_outcomes WHERE inbox_item_id = ${it0!.id}`)).toHaveLength(0);
  });
  it("issue : fournisseur saisi librement (2026-12-19) — créé une fois, fiche existante reprise avec ajout du rôle, isolé par tenant", async () => {
    const name = `[FICTIF] Fournisseur libre ${randomUUID().slice(0, 8)}`;
    const id1 = await A(f.users.adminA, (tx) => svc.orgIdByName(tx, { tenantId: f.tenantA, userId: f.users.adminA }, `  ${name}  `, "fournisseur"));
    const id2 = await A(f.users.adminA, (tx) => svc.orgIdByName(tx, { tenantId: f.tenantA, userId: f.users.adminA }, name.toUpperCase(), "fournisseur"));
    expect(id2).toBe(id1);
    const id3 = await A(f.users.adminA, (tx) => svc.orgIdByName(tx, { tenantId: f.tenantA, userId: f.users.adminA }, name, "client"));
    expect(id3).toBe(id1);
    const [o] = await A(f.users.adminA, (tx) => tx`SELECT name, kinds FROM organizations WHERE id = ${id1}`);
    expect(o).toEqual({ name, kinds: ["fournisseur", "client"] });
    // Autre tenant : la fiche du tenant A n'est ni vue ni modifiée ; une fiche distincte est créée
    const idB = await asUser(f.users.adminB, f.tenantB, (tx) => svc.orgIdByName(tx, { tenantId: f.tenantB, userId: f.users.adminB }, name, "fournisseur"));
    expect(idB).not.toBe(id1);
    expect(await A(f.users.adminA, (tx) => tx`SELECT kinds FROM organizations WHERE id = ${id1}`)).toEqual([{ kinds: ["fournisseur", "client"] }]);
  });
});
