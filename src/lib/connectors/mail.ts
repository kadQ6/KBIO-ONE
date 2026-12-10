import "server-only";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import { z } from "zod";

/**
 * Adaptateur messagerie standard IMAP (lecture) + SMTP (envoi), par ex. Hostinger.
 * TLS obligatoire (implicite ou STARTTLS, certificat vérifié). Exception : serveur local de test
 * (127.0.0.1/localhost) avec `MAIL_ALLOW_INSECURE_LOCALHOST=1`.
 */
const host = z.string().trim().toLowerCase().regex(/^[a-z0-9.-]{1,253}$/);
const port = z.coerce.number().int().min(1).max(65535);
const bool = z.unknown().optional().transform((v) => v === true || v === "true" || v === "on");
export const mailConfigSchema = z.object({
  username: z.string().trim().min(3).max(320),
  from_address: z.email().max(320),
  from_name: z.string().trim().max(200).nullish().transform((v) => v || null),
  imap_host: host, imap_port: port, imap_tls: bool,
  smtp_host: host, smtp_port: port, smtp_tls: bool,
  folder: z.string().trim().min(1).max(200).default("INBOX"),
  since_days: z.coerce.number().int().min(1).max(90).default(14),
  filter: z.enum(["contacts", "all"]).default("contacts"),
});
export type MailConfig = z.infer<typeof mailConfigSchema>;

/** Valeurs Hostinger documentées (modifiables). */
export const HOSTINGER_DEFAULTS = { imap_host: "imap.hostinger.com", imap_port: 993, imap_tls: true, smtp_host: "smtp.hostinger.com", smtp_port: 465, smtp_tls: true, folder: "INBOX", since_days: 14, filter: "contacts" } as const;

export type MailErrorKind = "auth" | "network" | "tls" | "folder" | "config" | "other";
export class MailError extends Error {
  constructor(public kind: MailErrorKind, message: string) { super(message); }
  get transient() { return this.kind === "network"; }
}

const isLocal = (h: string) => h === "127.0.0.1" || h === "localhost" || h === "::1";
const insecureAllowed = (h: string) => isLocal(h) && process.env.MAIL_ALLOW_INSECURE_LOCALHOST === "1";

// Adresses non publiques refusées (réseau interne du serveur, base, métadonnées cloud) : le mot de passe enregistré ne peut
// être envoyé qu'à un serveur de messagerie public. Exception : serveur local de test (MAIL_ALLOW_INSECURE_LOCALHOST=1).
const PRIVATE = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) PRIVATE.addSubnet(a, n, "ipv4");
for (const [a, n] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) PRIVATE.addSubnet(a, n, "ipv6");
export function isPrivateAddress(ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return PRIVATE.check(v4, "ipv4");
  const fam = isIP(ip);
  return fam === 0 || PRIVATE.check(ip, fam === 4 ? "ipv4" : "ipv6");
}
/** Refuse un hôte qui résout vers une adresse non publique. */
export async function assertPublicHost(h: string): Promise<void> {
  if (insecureAllowed(h)) return;
  let addrs: { address: string }[];
  try { addrs = await lookup(h, { all: true }); } catch (e) { throw classify(e); }
  if (addrs.length === 0 || addrs.some((a) => isPrivateAddress(a.address))) throw new MailError("config", "serveur interne ou adresse non publique refusé");
}

export function classify(e: unknown): MailError {
  if (e instanceof MailError) return e;
  const err = e as { code?: string; authenticationFailed?: boolean; responseCode?: number; message?: string; responseText?: string };
  const code = err?.code ?? "";
  const msg = String(err?.responseText ?? err?.message ?? "erreur inconnue").replace(/\s+/g, " ").slice(0, 300);
  if (err?.authenticationFailed || code === "EAUTH" || err?.responseCode === 535 || /AUTHENTICATIONFAILED|Invalid credentials|authentication failed/i.test(msg)) return new MailError("auth", msg);
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|TLS|SSL/i.test(code) || /certificate|TLS|SSL/i.test(msg)) return new MailError("tls", msg);
  if (["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "ESOCKET", "ECONNECTION", "EHOSTUNREACH", "ENETUNREACH", "NoConnection", "ETIMEOUT"].includes(code)
    || /timeout|timed out|socket|connection (closed|refused)/i.test(msg)) return new MailError("network", msg);
  if (/Mailbox doesn't exist|NONEXISTENT|Unknown Mailbox/i.test(msg)) return new MailError("folder", msg);
  return new MailError("other", msg);
}

function imapClient(cfg: MailConfig, password: string) {
  const plain = !cfg.imap_tls && insecureAllowed(cfg.imap_host);
  return new ImapFlow({
    host: cfg.imap_host, port: cfg.imap_port, secure: cfg.imap_tls,
    doSTARTTLS: cfg.imap_tls ? undefined : !plain,
    auth: { user: cfg.username, pass: password },
    logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 60_000,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
  });
}

function smtpTransport(cfg: MailConfig, password: string) {
  const plain = !cfg.smtp_tls && insecureAllowed(cfg.smtp_host);
  return nodemailer.createTransport({
    host: cfg.smtp_host, port: cfg.smtp_port, secure: cfg.smtp_tls, requireTLS: !cfg.smtp_tls && !plain, ignoreTLS: plain,
    auth: { user: cfg.username, pass: password },
    connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 60_000,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
  });
}

/** Vérification réelle : connexion IMAP + dossier existant + authentification SMTP. */
export async function testMail(cfg: MailConfig, password: string): Promise<{ messages: number }> {
  await assertPublicHost(cfg.imap_host);
  await assertPublicHost(cfg.smtp_host);
  const c = imapClient(cfg, password);
  let messages = 0;
  try {
    await c.connect();
    const st = await c.status(cfg.folder, { messages: true });
    messages = (st && st.messages) || 0;
  } catch (e) { throw classify(e); } finally { await c.logout().catch(() => c.close()); }
  try { await smtpTransport(cfg, password).verify(); } catch (e) { throw classify(e); }
  return { messages };
}

export interface RawMessage { uid: number; source: Buffer }
export interface FetchResult { uidvalidity: number; lastUid: number; messages: RawMessage[]; more: boolean }

/** Lecture ciblée : un dossier, messages postérieurs au curseur et à la fenêtre `since`, `max` par passage (lecture seule). */
export async function fetchMail(cfg: MailConfig, password: string, cursor: { uidvalidity: number | null; lastUid: number }, since: Date, max = 50): Promise<FetchResult> {
  await assertPublicHost(cfg.imap_host);
  const c = imapClient(cfg, password);
  try {
    await c.connect();
    const box = await c.mailboxOpen(cfg.folder, { readOnly: true });
    const uidvalidity = Number(box.uidValidity);
    const from = cursor.uidvalidity === uidvalidity ? cursor.lastUid : 0; // UIDVALIDITY changée : on repart (doublons évités par Message-ID)
    const found = ((await c.search({ since, uid: `${from + 1}:*` }, { uid: true })) || []).filter((u) => u > from).sort((a, b) => a - b);
    const batch = found.slice(0, max);
    const messages: RawMessage[] = [];
    if (batch.length) {
      for await (const m of c.fetch(batch.join(","), { uid: true, source: true }, { uid: true })) {
        if (m.source) messages.push({ uid: m.uid, source: m.source });
      }
    }
    messages.sort((a, b) => a.uid - b.uid);
    return { uidvalidity, lastUid: batch.length ? batch[batch.length - 1]! : from, messages, more: found.length > batch.length };
  } catch (e) { throw classify(e); } finally { await c.logout().catch(() => c.close()); }
}

export interface ParsedMail {
  messageId: string | null; subject: string | null; from: string | null; fromEmail: string | null; to: string | null; date: Date | null;
  text: string; inReplyTo: string | null;
  attachments: { filename: string; content: Buffer; contentType: string }[];
}

export async function parseMail(raw: Buffer): Promise<ParsedMail> {
  const m = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
  const addr = (a: typeof m.to) => (Array.isArray(a) ? a.map((x) => x.text).join(", ") : a?.text ?? null);
  const text = (m.text ?? (typeof m.html === "string" ? m.html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ") : "")).trim();
  return {
    messageId: m.messageId ?? null, subject: m.subject ?? null, from: m.from?.text ?? null, fromEmail: m.from?.value?.[0]?.address?.toLowerCase() ?? null,
    to: addr(m.to), date: m.date ?? null, text: text.slice(0, 200_000), inReplyTo: m.inReplyTo ?? null,
    attachments: m.attachments.filter((a) => a.contentDisposition !== "inline" || a.filename).map((a) => ({ filename: a.filename ?? "piece-jointe", content: a.content, contentType: a.contentType })),
  };
}

export interface OutgoingMail { to: string[]; cc: string[]; subject: string; text: string; messageId: string; inReplyTo?: string | null }
export async function sendMail(cfg: MailConfig, password: string, m: OutgoingMail): Promise<{ accepted: string[]; rejected: string[] }> {
  await assertPublicHost(cfg.smtp_host);
  try {
    const info = await smtpTransport(cfg, password).sendMail({
      from: cfg.from_name ? { name: cfg.from_name, address: cfg.from_address } : cfg.from_address,
      to: m.to, cc: m.cc.length ? m.cc : undefined, subject: m.subject, text: m.text, messageId: m.messageId,
      inReplyTo: m.inReplyTo ?? undefined, references: m.inReplyTo ?? undefined,
    });
    return { accepted: (info.accepted as string[]).map(String), rejected: (info.rejected as string[]).map(String) };
  } catch (e) { throw classify(e); }
}
