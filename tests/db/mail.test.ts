/**
 * Connecteur messagerie contre de vrais serveurs locaux : Dovecot (IMAP, scripts/mail-test-server.sh)
 * et smtp-server (SMTP, démarré ici). Ignoré si l'IMAP de test n'est pas joignable.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { ImapFlow } from "imapflow";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

vi.mock("server-only", () => ({}));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "kbio-mail-"));
process.env.CONNECTOR_SECRET_KEY = randomBytes(32).toString("base64");
process.env.MAIL_ALLOW_INSECURE_LOCALHOST = "1";

const IMAP_PORT = Number(process.env.MAIL_TEST_IMAP_PORT ?? 1143);
const USER = "tech-test@exemple.test", PASS = "Test-imap-2026";
const reachable = await new Promise<boolean>((res) => {
  const s = net.connect(IMAP_PORT, "127.0.0.1", () => { s.end(); res(true); }).on("error", () => res(false));
});
const svc = await import("../../src/lib/connectors/inbox-service");

let f: Fixture;
let project: string, code: string, folder: string, smtpPort: number;
let smtp: SMTPServer;
const received: { from: string; to: string[]; raw: string }[] = [];
const ctx = () => ({ userId: f.users.adminA, tenantId: f.tenantA });
const cfg = (o: Record<string, unknown> = {}) => ({
  username: USER, from_address: USER, from_name: "[FICTIF] Test", imap_host: "127.0.0.1", imap_port: IMAP_PORT, imap_tls: false,
  smtp_host: "127.0.0.1", smtp_port: smtpPort, smtp_tls: false, folder, since_days: 30, filter: "contacts", ...o,
});
const mail = (from: string, subject: string, id: string) => Buffer.from([
  `From: ${from}`, `To: ${USER}`, `Subject: ${subject}`, `Message-ID: <${id}>`, `Date: ${new Date().toUTCString()}`,
  "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", "Corps [FICTIF].", "",
].join("\r\n"));

async function append(...msgs: Buffer[]) {
  const c = new ImapFlow({ host: "127.0.0.1", port: IMAP_PORT, secure: false, doSTARTTLS: false, auth: { user: USER, pass: PASS }, logger: false });
  await c.connect();
  for (const m of msgs) await c.append(folder, m);
  await c.logout();
}

describe.skipIf(!reachable)("connecteur messagerie IMAP/SMTP (serveurs locaux réels)", () => {
  beforeAll(async () => {
    f = await createFixture();
    project = randomUUID();
    code = `KFR-2026-M${Math.floor(Math.random() * 90 + 10)}`;
    folder = `T${Date.now().toString(36)}`;
    await asSystem(async (tx) => {
      await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, manager_id)
               VALUES (${project}, ${f.tenantA}, ${code}, 'Projet mail', ${f.entityA}, 'installation', 'EUR', ${f.users.adminA})`;
      const [o] = await tx`INSERT INTO organizations (tenant_id, name, kinds, website) VALUES (${f.tenantA}, '[FICTIF] Hôpital', ${["hopital"]}, 'https://hopital.test') RETURNING id`;
      await tx`INSERT INTO contacts (tenant_id, organization_id, first_name, last_name, email) VALUES (${f.tenantA}, ${o!.id}, 'Dr', 'X', 'dr.x@hopital.test')`;
    });
    const c = new ImapFlow({ host: "127.0.0.1", port: IMAP_PORT, secure: false, doSTARTTLS: false, auth: { user: USER, pass: PASS }, logger: false });
    await c.connect(); await c.mailboxCreate(folder); await c.logout();
    smtp = new SMTPServer({
      authOptional: false, allowInsecureAuth: true, disabledCommands: ["STARTTLS"], logger: false,
      onAuth: (a, _s, cb) => (a.username === USER && a.password === PASS ? cb(null, { user: USER }) : cb(new Error("Invalid credentials"))),
      onData: (stream, s, cb) => {
        let raw = ""; stream.on("data", (d: Buffer) => { raw += d.toString(); });
        stream.on("end", () => { received.push({ from: String(s.envelope.mailFrom && s.envelope.mailFrom.address), to: s.envelope.rcptTo.map((r) => r.address), raw }); cb(); });
      },
    });
    await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", () => r()));
    smtpPort = (smtp.server.address() as net.AddressInfo).port;
  });
  afterAll(async () => { smtp?.close(); await sql.end(); });

  it("mauvais mot de passe : statut erreur visible, secret jamais lisible", async () => {
    const r = await svc.saveMailConnection(ctx(), cfg(), "mauvais");
    expect(r).toEqual({ ok: false, kind: "auth" });
    const [c] = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT status, last_error FROM connections WHERE user_id = ${f.users.adminA}`);
    expect(c!.status).toBe("erreur");
    expect(c!.last_error).toMatch(/^auth:/);
    expect(c!.last_error).not.toContain("mauvais");
    const [s] = await asSystem((tx) => tx`SELECT secret_enc FROM connection_secrets`);
    expect(String(s!.secret_enc)).not.toContain("mauvais");
  });

  it("bon mot de passe : test réel IMAP + SMTP → connecté", async () => {
    expect(await svc.saveMailConnection(ctx(), cfg(), PASS)).toMatchObject({ ok: true, messages: 0 });
    const jobs = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT kind, status FROM sync_jobs ORDER BY started_at`);
    expect(jobs.map((j) => `${j.kind}:${j.status}`)).toEqual(["test:echec", "test:reussi"]);
  });

  it("synchronisation ciblée : contact connu importé, inconnu ignoré, doublon de Message-ID ignoré", async () => {
    const m1 = mail("Dr X <dr.x@hopital.test>", `Livraison ${code}`, `a-${folder}@hopital.test`);
    await append(m1, mail("spam@inconnu.test", "Promo", `b-${folder}@inconnu.test`), m1);
    const r = await svc.syncMail(ctx());
    expect(r).toEqual({ ok: true, stats: { fetched: 3, created: 1, duplicates: 1, skipped: 1, more: false } });
    const items = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT subject, suggestion, external_id FROM inbox_items WHERE source = 'email'`);
    expect(items).toHaveLength(1);
    expect(items[0]!.suggestion.projects[0].id).toBe(project);
    expect(items[0]!.external_id).toBe(`<a-${folder}@hopital.test>`);
    // passage suivant : curseur → rien de nouveau
    expect(await svc.syncMail(ctx())).toEqual({ ok: true, stats: { fetched: 0, created: 0, duplicates: 0, skipped: 0, more: false } });
  });

  it("reprise après changement d'UIDVALIDITY : relecture sans doublon", async () => {
    await asSystem((tx) => tx`UPDATE connections SET imap_uidvalidity = 1 WHERE user_id = ${f.users.adminA}`);
    expect(await svc.syncMail(ctx())).toEqual({ ok: true, stats: { fetched: 3, created: 0, duplicates: 2, skipped: 1, more: false } });
  });

  it("erreur réseau : 3 essais, erreur visible, connexion conservée pour le prochain passage", async () => {
    await asSystem((tx) => tx`UPDATE connections SET config = config || '{"imap_port": 1}'::jsonb WHERE user_id = ${f.users.adminA}`);
    expect(await svc.syncMail(ctx(), "manuel", 1)).toEqual({ ok: false, kind: "network" });
    const [j] = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT status, attempts, error FROM sync_jobs WHERE kind = 'fetch' ORDER BY started_at DESC LIMIT 1`);
    expect(j).toMatchObject({ status: "echec", attempts: 3 });
    const [c] = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT status, last_error FROM connections`);
    expect(c!.status).toBe("connecte");
    expect(c!.last_error).toMatch(/^network:/);
    // restauration
    await asSystem((tx) => tx`UPDATE connections SET config = config || ${sql.json({ imap_port: IMAP_PORT })} WHERE user_id = ${f.users.adminA}`);
    expect((await svc.syncMail(ctx())).ok).toBe(true);
  });

  it("envoi d'un brouillon validé : une seule fois", async () => {
    const d = randomUUID();
    await asUser(f.users.adminA, f.tenantA, (tx) => tx`INSERT INTO email_drafts (id, tenant_id, project_id, to_addrs, subject, body, in_reply_to)
      VALUES (${d}, ${f.tenantA}, ${project}, ${["dr.x@hopital.test"]}, ${`Re: Livraison ${code}`}, 'Bien reçu. [FICTIF]', ${`<a-${folder}@hopital.test>`})`);
    expect(await svc.sendDraft(ctx(), d)).toEqual({ ok: true });
    expect(await svc.sendDraft(ctx(), d)).toEqual({ ok: false, kind: "notSendable" });
    expect(received).toHaveLength(1);
    expect(received[0]!.to).toEqual(["dr.x@hopital.test"]);
    expect(received[0]!.raw).toMatch(new RegExp(`In-Reply-To: <a-${folder}@hopital.test>`));
    const [row] = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT status, sent_at, message_id FROM email_drafts WHERE id = ${d}`);
    expect(row!.status).toBe("envoye");
    expect(received[0]!.raw).toContain(String(row!.message_id));
  });

  it("déconnexion : secret supprimé, plus de lecture ni d'envoi ; données conservées", async () => {
    const [c] = await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT id FROM connections`);
    expect(await svc.disconnectMail(ctx(), String(c!.id))).toBe(true);
    expect(await asSystem((tx) => tx`SELECT 1 FROM connection_secrets WHERE connection_id = ${c!.id}`)).toHaveLength(0);
    expect(await svc.syncMail(ctx())).toEqual({ ok: false, kind: "notConnected" });
    expect(await asUser(f.users.adminA, f.tenantA, (tx) => tx`SELECT id FROM inbox_items WHERE source = 'email'`)).toHaveLength(1);
    // reconnexion : le mot de passe doit être ressaisi
    expect(await svc.saveMailConnection(ctx(), cfg(), null)).toEqual({ ok: false, kind: "config" });
    expect((await svc.saveMailConnection(ctx(), cfg(), PASS)).ok).toBe(true);
  });
});
