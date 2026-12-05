/**
 * Essai réel d'une boîte IMAP/SMTP (Hostinger par défaut) avec le code de l'application, sans base ni serveur web.
 * Lecture seule par défaut ; aucun message modifié. Le mot de passe est demandé sans écho (ou MAIL_PASSWORD), jamais affiché ni enregistré.
 *   npx tsx --conditions=react-server scripts/mail-check.ts --email prenom.nom@kbio-conseil.com [--days 7] [--folder INBOX]
 *     [--imap-host imap.hostinger.com --imap-port 993 --smtp-host smtp.hostinger.com --smtp-port 465] [--send-to-self]
 * --send-to-self : envoie UN message d'essai à la même adresse (seul envoi possible avec ce script).
 */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { classify, fetchMail, HOSTINGER_DEFAULTS, mailConfigSchema, parseMail, sendMail, testMail } from "../src/lib/connectors/mail";

const { values: a } = parseArgs({ options: {
  email: { type: "string" }, username: { type: "string" }, days: { type: "string", default: "7" }, folder: { type: "string" },
  "imap-host": { type: "string" }, "imap-port": { type: "string" }, "smtp-host": { type: "string" }, "smtp-port": { type: "string" },
  "send-to-self": { type: "boolean", default: false }, "plain-local": { type: "boolean", default: false },
} });
if (!a.email) { console.error("--email requis"); process.exit(2); }

async function askHidden(q: string): Promise<string> {
  if (process.env.MAIL_PASSWORD) return process.env.MAIL_PASSWORD;
  if (!process.stdin.isTTY) { console.error("Terminal interactif requis (ou MAIL_PASSWORD)."); process.exit(2); }
  process.stdout.write(q);
  process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let s = "";
    process.stdin.on("data", (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") { process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write("\n"); return resolve(s); }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f") s = s.slice(0, -1); else s += c;
      }
    });
  });
}

const cfg = mailConfigSchema.parse({
  ...HOSTINGER_DEFAULTS, username: a.username ?? a.email, from_address: a.email, folder: a.folder ?? HOSTINGER_DEFAULTS.folder, since_days: a.days,
  imap_host: a["imap-host"] ?? HOSTINGER_DEFAULTS.imap_host, imap_port: a["imap-port"] ?? HOSTINGER_DEFAULTS.imap_port,
  smtp_host: a["smtp-host"] ?? HOSTINGER_DEFAULTS.smtp_host, smtp_port: a["smtp-port"] ?? HOSTINGER_DEFAULTS.smtp_port,
  // Tests seulement : serveur local sans TLS (refusé hors 127.0.0.1 et sans MAIL_ALLOW_INSECURE_LOCALHOST=1)
  ...(a["plain-local"] ? { imap_tls: false, smtp_tls: false } : {}),
});
const password = await askHidden(`Mot de passe de ${cfg.username} : `);
const step = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t0 = Date.now();
  try { const r = await fn(); console.log(`✔ ${label} (${Date.now() - t0} ms)`); return r; }
  catch (e) { const m = classify(e); console.error(`✘ ${label} — ${m.kind} : ${m.message}`); process.exit(1); }
};

const tls = (on: boolean) => (on ? "TLS" : "SANS TLS — test local");
console.log(`IMAP ${cfg.imap_host}:${cfg.imap_port} (${tls(cfg.imap_tls)}) · SMTP ${cfg.smtp_host}:${cfg.smtp_port} (${tls(cfg.smtp_tls)}) · dossier ${cfg.folder}`);
const t = await step("Connexion IMAP + dossier + authentification SMTP (certificats vérifiés)", () => testMail(cfg, password));
console.log(`  ${t.messages} message(s) dans ${cfg.folder}`);
const since = new Date(Date.now() - cfg.since_days * 86_400_000);
const f = await step(`Lecture seule des ${cfg.since_days} derniers jours (5 messages max)`, () => fetchMail(cfg, password, { uidvalidity: null, lastUid: 0 }, since, 5));
let attachments = 0, withId = 0;
for (const m of f.messages) { const p = await parseMail(m.source); attachments += p.attachments.length; if (p.messageId) withId++; }
console.log(`  ${f.messages.length} message(s) lus et analysés (${withId} avec Message-ID, ${attachments} pièce(s) jointe(s))${f.more ? ", d'autres restent" : ""} ; UIDVALIDITY ${f.uidvalidity}`);
console.log("  (contenus non affichés)");
if (a["send-to-self"]) {
  const r = await step(`Envoi d'un message d'essai à ${cfg.from_address}`, () => sendMail(cfg, password, {
    to: [cfg.from_address], cc: [], subject: "[K'BIO ONE] Essai de connexion SMTP", text: "Message d'essai envoyé par scripts/mail-check.ts. Aucune action requise.",
    messageId: `<${randomUUID()}@kbio-one.local>` }));
  console.log(`  accepté : ${r.accepted.length}, refusé : ${r.rejected.length}`);
}
console.log("Essai terminé.");
