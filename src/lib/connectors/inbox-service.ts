import "server-only";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { withSystem, withUser, type DbContext, type Tx } from "@/lib/db";
import { emailOf, suggest, type SuggestRefs } from "@/lib/domain/inbox";
import { detectInboxKind, MAX_UPLOAD_BYTES, putObject, sha256 } from "@/lib/storage";
import { classify, fetchMail, MailError, mailConfigSchema, parseMail, sendMail, testMail, type MailConfig } from "./mail";

/* ------------------------------------------------------------------ Documents & suggestions */

export async function storeDocument(tx: Tx, tenantId: string, buf: Buffer, filename: string, mime: string, category: string): Promise<string> {
  const { key, hash } = await putObject(tenantId, buf);
  await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
           VALUES (${randomUUID()}, ${tenantId}, ${path.basename(filename).slice(0, 300) || "fichier"}, ${mime}, ${buf.length}, ${hash}, ${key}, ${category})
           ON CONFLICT (tenant_id, sha256) DO NOTHING`;
  const [d] = await tx`SELECT id FROM documents WHERE tenant_id = ${tenantId} AND sha256 = ${hash}`;
  if (!d) throw new Error("document inaccessible");
  return String(d.id);
}

export async function loadSuggestRefs(tx: Tx): Promise<SuggestRefs> {
  const [projects, organizations, contacts, equipment] = await Promise.all([
    tx`SELECT id, code, title, client_org_id, status IN ('preparation','actif','suspendu') AS active FROM projects WHERE archived_at IS NULL LIMIT 5000`,
    tx`SELECT id, name, website, email FROM organizations WHERE archived_at IS NULL LIMIT 5000`,
    tx`SELECT id, email, organization_id, concat_ws(' ', first_name, last_name) AS name FROM contacts WHERE archived_at IS NULL AND email IS NOT NULL LIMIT 10000`,
    tx`SELECT e.id, e.code, e.serial_number, CASE WHEN e.project_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[e.project_id] END AS project_ids
       FROM equipment e WHERE e.archived_at IS NULL LIMIT 10000`,
  ]);
  return {
    projects: projects.map((p) => ({ id: String(p.id), code: String(p.code), title: String(p.title), client_org_id: (p.client_org_id as string) ?? null, active: !!p.active })),
    organizations: organizations.map((o) => ({ id: String(o.id), name: String(o.name), website: (o.website as string) ?? null, email: (o.email as string) ?? null })),
    contacts: contacts.map((c) => ({ id: String(c.id), email: (c.email as string) ?? null, organization_id: (c.organization_id as string) ?? null, name: String(c.name) })),
    equipment: (equipment as Record<string, unknown>[]).map((e) => ({ id: String(e.id), code: String(e.code), serial_number: (e.serial_number as string) ?? null, project_ids: (e.project_ids as string[]) ?? [] })),
  };
}

/* ------------------------------------------------------------------ Ingestion (idempotente) */

export type IngestResult = { status: "created" | "duplicate"; id: string } | { status: "skipped"; reason: string };

/** Email brut (IMAP ou fichier .eml) → élément d'Inbox + original + pièces jointes acceptées. */
export async function ingestEmail(tx: Tx, ctx: DbContext, raw: Buffer, opts: { connectionId?: string; refs: SuggestRefs; filter?: "contacts" | "all"; filename?: string }): Promise<IngestResult> {
  const hash = sha256(raw);
  const m = await parseMail(raw);
  const externalId = opts.connectionId ? (m.messageId ?? `sha256:${hash}`).slice(0, 1000) : null;
  const dup = await tx`SELECT id FROM inbox_items WHERE owner_id = ${ctx.userId} AND (content_hash = ${hash}
    OR (${externalId}::text IS NOT NULL AND connection_id = ${opts.connectionId ?? null} AND external_id = ${externalId}))`;
  if (dup[0]) return { status: "duplicate", id: String(dup[0].id) };
  if (opts.filter === "contacts" && !isKnownSender(m.fromEmail, opts.refs)) return { status: "skipped", reason: "unknownSender" };

  const accepted: { filename: string; buf: Buffer; mime: string }[] = [];
  const ignored: string[] = [];
  for (const a of m.attachments) {
    const k = a.content.length <= MAX_UPLOAD_BYTES ? detectInboxKind(a.filename, a.content) : null;
    if (k) accepted.push({ filename: a.filename, buf: a.content, mime: k.mime }); else ignored.push(a.filename);
  }
  const s = suggest({ subject: m.subject, body: m.text, sender: m.from, filenames: accepted.map((a) => a.filename) }, opts.refs);
  const id = randomUUID();
  const ins = await tx`INSERT INTO inbox_items ${tx({
    id, tenant_id: ctx.tenantId, owner_id: ctx.userId, source: "email", connection_id: opts.connectionId ?? null, external_id: externalId,
    content_hash: hash, subject: m.subject?.slice(0, 1000) ?? null, sender: m.from?.slice(0, 500) ?? null, sender_email: m.fromEmail?.slice(0, 320) ?? null,
    recipients: m.to?.slice(0, 4000) ?? null, received_at: m.date ?? new Date(), body_text: m.text || null,
    suggestion: { ...s, ignored_attachments: ignored, in_reply_to: m.inReplyTo, message_id: m.messageId } as never,
  })} ON CONFLICT DO NOTHING`;
  if (ins.count === 0) return { status: "duplicate", id };
  const orig = await storeDocument(tx, ctx.tenantId, raw, opts.filename ?? `${(m.subject ?? "email").replace(/[^\p{L}\p{N} _.-]+/gu, "").slice(0, 80) || "email"}.eml`, "message/rfc822", "email_original");
  await tx`INSERT INTO inbox_attachments (tenant_id, inbox_item_id, document_id, filename, is_original) VALUES (${ctx.tenantId}, ${id}, ${orig}, ${opts.filename ?? "message.eml"}, true) ON CONFLICT DO NOTHING`;
  for (const a of accepted) {
    const d = await storeDocument(tx, ctx.tenantId, a.buf, a.filename, a.mime, "inbox");
    await tx`INSERT INTO inbox_attachments (tenant_id, inbox_item_id, document_id, filename) VALUES (${ctx.tenantId}, ${id}, ${d}, ${a.filename.slice(0, 300)}) ON CONFLICT DO NOTHING`;
  }
  return { status: "created", id };
}

function isKnownSender(from: string | null, refs: SuggestRefs): boolean {
  if (!from) return false;
  const dom = from.split("@")[1];
  return refs.contacts.some((c) => c.email?.toLowerCase() === from)
    || refs.organizations.some((o) => [o.website, o.email].some((v) => v && dom && (emailOf(v)?.endsWith(`@${dom}`) || v.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] === dom)));
}

/** Fichier déposé (PDF, Excel, image, .eml…) → élément d'Inbox ; même fichier = même élément. */
export async function ingestFile(tx: Tx, ctx: DbContext, buf: Buffer, filename: string, refs: SuggestRefs): Promise<IngestResult> {
  const kind = detectInboxKind(filename, buf);
  if (!kind) return { status: "skipped", reason: "badFile" };
  if (kind.ext === "eml") return ingestEmail(tx, ctx, buf, { refs, filename });
  const hash = sha256(buf);
  const [dup] = await tx`SELECT id FROM inbox_items WHERE owner_id = ${ctx.userId} AND content_hash = ${hash}`;
  if (dup) return { status: "duplicate", id: String(dup.id) };
  const name = path.basename(filename).slice(0, 300);
  const s = suggest({ subject: name, filenames: [name] }, refs);
  const id = randomUUID();
  await tx`INSERT INTO inbox_items ${tx({ id, tenant_id: ctx.tenantId, owner_id: ctx.userId, source: "fichier", content_hash: hash, subject: name, suggestion: s as never })}`;
  const d = await storeDocument(tx, ctx.tenantId, buf, name, kind.mime, "inbox");
  await tx`INSERT INTO inbox_attachments (tenant_id, inbox_item_id, document_id, filename, is_original) VALUES (${ctx.tenantId}, ${id}, ${d}, ${name}, true)`;
  return { status: "created", id };
}

export async function ingestText(tx: Tx, ctx: DbContext, text: string, refs: SuggestRefs): Promise<IngestResult> {
  const body = text.trim().slice(0, 200_000);
  const hash = sha256(Buffer.from(body.replace(/\s+/g, " "), "utf8"));
  const [dup] = await tx`SELECT id FROM inbox_items WHERE owner_id = ${ctx.userId} AND content_hash = ${hash}`;
  if (dup) return { status: "duplicate", id: String(dup.id) };
  const id = randomUUID();
  const subject = body.split("\n")[0]!.slice(0, 200);
  await tx`INSERT INTO inbox_items ${tx({ id, tenant_id: ctx.tenantId, owner_id: ctx.userId, source: "texte", content_hash: hash, subject, body_text: body, suggestion: suggest({ body }, refs) as never })}`;
  return { status: "created", id };
}

/* ------------------------------------------------------------------ Connexion messagerie */

async function loadSecret(connectionId: string): Promise<string | null> {
  const [s] = await withSystem((tx) => tx`SELECT secret_enc FROM connection_secrets WHERE connection_id = ${connectionId}`, "connector");
  return s ? decryptSecret(String(s.secret_enc)) : null;
}

const errText = (e: MailError) => `${e.kind}: ${e.message}`.slice(0, 2000);

/** Enregistre (ou met à jour) la connexion puis la teste réellement ; le statut reflète le résultat. */
export async function saveMailConnection(ctx: DbContext, rawConfig: unknown, password: string | null): Promise<{ ok: true; messages: number } | { ok: false; kind: string }> {
  const cfg = mailConfigSchema.parse(rawConfig);
  let target = false; // serveur ou identifiant modifié
  const id = await withUser(ctx, async (tx) => {
    const [ex] = await tx`SELECT id, config FROM connections WHERE provider = 'mail' AND user_id = ${ctx.userId}`;
    if (ex) {
      const old = (ex.config ?? {}) as Partial<MailConfig>;
      target = (["username", "imap_host", "imap_port", "smtp_host", "smtp_port"] as const).some((k) => String(old[k] ?? "") !== String(cfg[k]));
      await tx`UPDATE connections SET config = ${tx.json(cfg as never)}, status = 'non_teste' WHERE id = ${ex.id}`;
      return String(ex.id);
    }
    const nid = randomUUID();
    await tx`INSERT INTO connections (id, tenant_id, user_id, provider, config) VALUES (${nid}, ${ctx.tenantId}, ${ctx.userId}, 'mail', ${tx.json(cfg as never)})`;
    return nid;
  });
  // Le mot de passe enregistré n'est jamais envoyé à un autre serveur ou pour un autre identifiant : il doit être ressaisi
  if (target && !password) {
    await withSystem((tx) => tx`DELETE FROM connection_secrets WHERE connection_id = ${id}`, "connector");
    return finishTest(ctx, id, new MailError("config", "mot de passe à ressaisir après changement de serveur ou d'identifiant"));
  }
  if (password) {
    const enc = encryptSecret(password);
    await withSystem((tx) => tx`INSERT INTO connection_secrets (connection_id, secret_enc) VALUES (${id}, ${enc})
      ON CONFLICT (connection_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, updated_at = now()`, "connector");
  }
  const pwd = password ?? (await loadSecret(id));
  if (!pwd) return finishTest(ctx, id, new MailError("config", "mot de passe manquant"));
  try {
    const r = await testMail(cfg, pwd);
    await finishTest(ctx, id, null, { messages: r.messages });
    return { ok: true, messages: r.messages };
  } catch (e) {
    return finishTest(ctx, id, classify(e));
  }
}

async function finishTest(ctx: DbContext, id: string, err: MailError | null, stats: Record<string, number> = {}) {
  await withUser(ctx, async (tx) => {
    await tx`INSERT INTO sync_jobs (tenant_id, connection_id, kind, status, stats, error, finished_at)
      VALUES (${ctx.tenantId}, ${id}, 'test', ${err ? "echec" : "reussi"}, ${tx.json(stats)}, ${err ? errText(err) : null}, now())`;
    await (err
      ? tx`UPDATE connections SET status = 'erreur', last_error = ${errText(err)}, last_error_at = now() WHERE id = ${id}`
      : tx`UPDATE connections SET status = 'connecte', last_success_at = now() WHERE id = ${id}`);
  });
  return err ? { ok: false as const, kind: err.kind } : { ok: true as const, messages: stats.messages ?? 0 };
}

/** Déconnexion : secret supprimé, plus aucune lecture ni envoi ; les éléments déjà importés sont conservés. */
export async function disconnectMail(ctx: DbContext, id: string): Promise<boolean> {
  const n = await withUser(ctx, (tx) => tx`UPDATE connections SET status = 'deconnecte' WHERE id = ${id} AND user_id = ${ctx.userId}`);
  if (n.count === 0) return false;
  await withSystem((tx) => tx`DELETE FROM connection_secrets WHERE connection_id = ${id}`, "connector");
  return true;
}

export type SyncStats = { fetched: number; created: number; duplicates: number; skipped: number; more: boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Synchronisation : un passage, réessais (×3) sur erreur réseau uniquement, journal dans sync_jobs. */
export async function syncMail(ctx: DbContext, trigger: "manuel" | "planifie" = "manuel", retryDelayMs = 1000): Promise<{ ok: true; stats: SyncStats } | { ok: false; kind: string }> {
  const conn = await withUser(ctx, async (tx) => (await tx`SELECT * FROM connections WHERE provider = 'mail' AND user_id = ${ctx.userId}`)[0]);
  if (!conn || conn.status === "deconnecte") return { ok: false, kind: "notConnected" };
  const id = String(conn.id);
  const jobId = randomUUID();
  await withUser(ctx, (tx) => tx`INSERT INTO sync_jobs (id, tenant_id, connection_id, kind, trigger) VALUES (${jobId}, ${ctx.tenantId}, ${id}, 'fetch', ${trigger})`);
  let attempts = 0;
  try {
    const pwd = await loadSecret(id);
    if (!pwd) throw new MailError("config", "mot de passe manquant");
    const cfg: MailConfig = mailConfigSchema.parse(conn.config);
    const since = new Date(Date.now() - cfg.since_days * 86_400_000);
    let res: Awaited<ReturnType<typeof fetchMail>> | null = null;
    for (;;) {
      attempts++;
      try { res = await fetchMail(cfg, pwd, { uidvalidity: conn.imap_uidvalidity == null ? null : Number(conn.imap_uidvalidity), lastUid: Number(conn.imap_last_uid) }, since); break; }
      catch (e) { const me = classify(e); if (!me.transient || attempts >= 3) throw me; await sleep(retryDelayMs * attempts); }
    }
    const stats: SyncStats = { fetched: res.messages.length, created: 0, duplicates: 0, skipped: 0, more: res.more };
    await withUser(ctx, async (tx) => {
      const refs = await loadSuggestRefs(tx);
      for (const m of res!.messages) {
        const r = await ingestEmail(tx, ctx, m.source, { connectionId: id, refs, filter: cfg.filter });
        stats[r.status === "created" ? "created" : r.status === "duplicate" ? "duplicates" : "skipped"]++;
      }
      await tx`UPDATE connections SET imap_uidvalidity = ${res!.uidvalidity}, imap_last_uid = ${res!.lastUid}, status = 'connecte',
        last_sync_at = now(), last_success_at = now() WHERE id = ${id}`;
      await tx`UPDATE sync_jobs SET status = 'reussi', attempts = ${attempts}, stats = ${tx.json(stats)}, finished_at = now() WHERE id = ${jobId}`;
    });
    return { ok: true, stats };
  } catch (e) {
    const me = classify(e);
    await withUser(ctx, async (tx) => {
      await tx`UPDATE sync_jobs SET status = 'echec', attempts = ${Math.max(1, attempts)}, error = ${errText(me)}, finished_at = now() WHERE id = ${jobId}`;
      // Erreur réseau : la connexion reste active (nouvel essai au prochain passage) ; sinon elle passe en erreur.
      await tx`UPDATE connections SET last_error = ${errText(me)}, last_error_at = now(), last_sync_at = now(),
        status = ${me.transient ? "connecte" : "erreur"} WHERE id = ${id}`;
    });
    return { ok: false, kind: me.kind };
  }
}

/** Envoi d'un brouillon validé : verrou « envoi » (pas de double envoi), pas de réessai automatique. */
export async function sendDraft(ctx: DbContext, draftId: string): Promise<{ ok: true } | { ok: false; kind: string }> {
  const conn = await withUser(ctx, async (tx) => (await tx`SELECT * FROM connections WHERE provider = 'mail' AND user_id = ${ctx.userId} AND status <> 'deconnecte'`)[0]);
  if (!conn) return { ok: false, kind: "notConnected" };
  const cfg: MailConfig = mailConfigSchema.parse(conn.config);
  const domain = cfg.from_address.split("@")[1];
  const draft = await withUser(ctx, async (tx) => (await tx`UPDATE email_drafts SET status = 'envoi', message_id = coalesce(message_id, ${`<${randomUUID()}@${domain}>`})
    WHERE id = ${draftId} AND status IN ('brouillon','echec') RETURNING *`)[0]);
  if (!draft) return { ok: false, kind: "notSendable" };
  const jobId = randomUUID();
  await withUser(ctx, (tx) => tx`INSERT INTO sync_jobs (id, tenant_id, connection_id, kind) VALUES (${jobId}, ${ctx.tenantId}, ${conn.id}, 'send')`);
  try {
    const pwd = await loadSecret(String(conn.id));
    if (!pwd) throw new MailError("config", "mot de passe manquant");
    const r = await sendMail(cfg, pwd, { to: draft.to_addrs as string[], cc: draft.cc_addrs as string[], subject: String(draft.subject), text: String(draft.body),
      messageId: String(draft.message_id), inReplyTo: (draft.in_reply_to as string) ?? null });
    if (r.accepted.length === 0) throw new MailError("other", `destinataires refusés : ${r.rejected.join(", ")}`);
    await withUser(ctx, async (tx) => {
      await tx`UPDATE email_drafts SET status = 'envoye', error = ${r.rejected.length ? `refusés : ${r.rejected.join(", ")}` : null} WHERE id = ${draftId}`;
      await tx`UPDATE sync_jobs SET status = 'reussi', stats = ${tx.json({ accepted: r.accepted.length, rejected: r.rejected.length })}, finished_at = now() WHERE id = ${jobId}`;
    });
    return { ok: true };
  } catch (e) {
    const me = classify(e);
    await withUser(ctx, async (tx) => {
      await tx`UPDATE email_drafts SET status = 'echec', error = ${errText(me)} WHERE id = ${draftId}`;
      await tx`UPDATE sync_jobs SET status = 'echec', error = ${errText(me)}, finished_at = now() WHERE id = ${jobId}`;
      if (me.kind === "auth") await tx`UPDATE connections SET status = 'erreur', last_error = ${errText(me)}, last_error_at = now() WHERE id = ${conn.id}`;
    });
    return { ok: false, kind: me.kind };
  }
}

/** Passage planifié : connexions actives uniquement, chacune sous l'identité de son propriétaire (RLS). */
export async function syncAllMail(): Promise<{ connections: number; ok: number; failed: number }> {
  const rows = await withSystem((tx) => tx`SELECT c.tenant_id, c.user_id FROM connections c JOIN connection_secrets s ON s.connection_id = c.id
    JOIN memberships m ON m.tenant_id = c.tenant_id AND m.user_id = c.user_id AND m.is_active
    WHERE c.provider = 'mail' AND c.status = 'connecte'`, "connector");
  let ok = 0, failed = 0;
  for (const r of rows) {
    const res = await syncMail({ userId: String(r.user_id), tenantId: String(r.tenant_id) }, "planifie").catch(() => ({ ok: false }));
    if (res.ok) ok++; else failed++;
  }
  return { connections: rows.length, ok, failed };
}

/**
 * K'Inbox › issue (2026-12-19) : organisation saisie librement (« + Nouveau fournisseur / client »). Reprend une fiche non archivée
 * de même nom (casse et espaces ignorés) en lui ajoutant le rôle si absent, sinon crée la fiche. Droits : RLS de l'annuaire.
 */
export async function orgIdByName(tx: Tx, u: { tenantId: string; userId: string }, name: string, kind: "fournisseur" | "client"): Promise<string> {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 300);
  if (!clean) throw new Error("nom requis");
  const [ex] = await tx`UPDATE organizations SET kinds = CASE WHEN ${kind}::text = ANY(kinds) THEN kinds ELSE array_append(kinds, ${kind}::text) END
    WHERE id = (SELECT id FROM organizations WHERE archived_at IS NULL AND lower(btrim(name)) = lower(${clean}) ORDER BY created_at LIMIT 1) RETURNING id`;
  if (ex) return String(ex.id);
  const [o] = await tx`INSERT INTO organizations (tenant_id, name, kinds, notes, created_by)
    VALUES (${u.tenantId}, ${clean}, ARRAY[${kind}]::text[], ${"Créée depuis K'Inbox"}, ${u.userId}) RETURNING id`;
  return String(o!.id);
}
