import "server-only";
import { randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { withSystem, withUser, type DbContext } from "@/lib/db";
import { CalendarUrlError, normalizeIcsUrl, parseIcsEvents, type AgendaEvent } from "@/lib/domain/calendar";

/** Agenda en lecture seule : adresse iCal privée chiffrée, lecture à la demande avec cache court, état visible (dernier succès / erreur). */

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const CACHE_MS = 10 * 60_000;
/** Fenêtre chargée : 31 jours passés (navigation de la frise « 14 jours ») à 92 jours à venir. */
const WINDOW_BEFORE = 31;
const WINDOW_DAYS = 92;

export type CalendarErrorKind = "invalid" | "host" | "network" | "notFound" | "format" | "tooLarge" | "noKey";
export class CalendarError extends Error { constructor(public kind: CalendarErrorKind, msg?: string) { super(msg ?? kind); } }

const cache = new Map<string, { at: number; events: AgendaEvent[] }>();

async function download(url: string): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let res: Response;
    try {
      res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "text/calendar" }, cache: "no-store" });
    } catch (e) { throw new CalendarError("network", (e as Error).message); }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new CalendarError("network", `redirection ${res.status} sans adresse`);
      try { current = normalizeIcsUrl(new URL(loc, current).toString()); } catch { throw new CalendarError("host", "redirection vers un hôte non autorisé"); }
      continue;
    }
    if (res.status === 404 || res.status === 403 || res.status === 401) throw new CalendarError("notFound", `HTTP ${res.status}`);
    if (!res.ok) throw new CalendarError("network", `HTTP ${res.status}`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw new CalendarError("tooLarge");
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new CalendarError("tooLarge");
    const text = buf.toString("utf8");
    if (!text.includes("BEGIN:VCALENDAR")) throw new CalendarError("format", "réponse qui n'est pas un calendrier iCal");
    return text;
  }
  throw new CalendarError("network", "trop de redirections");
}

function windowFrom(now = new Date()) {
  const from = new Date(now); from.setUTCHours(0, 0, 0, 0); from.setUTCDate(from.getUTCDate() - WINDOW_BEFORE);
  const to = new Date(now); to.setUTCHours(0, 0, 0, 0); to.setUTCDate(to.getUTCDate() + WINDOW_DAYS + 1);
  return { from, to };
}

function readEvents(ics: string): AgendaEvent[] {
  const { from, to } = windowFrom();
  try { return parseIcsEvents(ics, from, to, 500); } catch (e) { throw new CalendarError("format", (e as Error).message); }
}

async function loadSecret(id: string): Promise<string | null> {
  const [s] = await withSystem((tx) => tx`SELECT secret_enc FROM connection_secrets WHERE connection_id = ${id}`, "connector");
  return s ? decryptSecret(String(s.secret_enc)) : null;
}

async function record(ctx: DbContext, id: string, err: CalendarError | null) {
  await withUser(ctx, (tx) => err
    ? tx`UPDATE connections SET status = 'erreur', last_sync_at = now(), last_error = ${`${err.kind}: ${err.message}`.slice(0, 2000)}, last_error_at = now() WHERE id = ${id}`
    : tx`UPDATE connections SET status = 'connecte', last_sync_at = now(), last_success_at = now() WHERE id = ${id}`);
}

/** Enregistre (ou remplace) l'adresse, la teste immédiatement et renvoie le nombre d'évènements lus sur la fenêtre. */
export async function saveCalendarConnection(ctx: DbContext, rawUrl: string, label: string): Promise<{ ok: true; events: number } | { ok: false; kind: CalendarErrorKind }> {
  let url: string;
  try { url = normalizeIcsUrl(rawUrl); } catch (e) { return { ok: false, kind: e instanceof CalendarUrlError && e.message === "host" ? "host" : "invalid" }; }
  const config = { label: label.trim().slice(0, 120) || "Agenda" };
  const id = await withUser(ctx, async (tx) => {
    const [ex] = await tx`SELECT id FROM connections WHERE provider = 'calendar' AND user_id = ${ctx.userId}`;
    if (ex) { await tx`UPDATE connections SET config = ${tx.json(config)}, status = 'non_teste' WHERE id = ${ex.id}`; return String(ex.id); }
    const nid = randomUUID();
    await tx`INSERT INTO connections (id, tenant_id, user_id, provider, config) VALUES (${nid}, ${ctx.tenantId}, ${ctx.userId}, 'calendar', ${tx.json(config)})`;
    return nid;
  });
  const enc = encryptSecret(url);
  await withSystem((tx) => tx`INSERT INTO connection_secrets (connection_id, secret_enc) VALUES (${id}, ${enc})
    ON CONFLICT (connection_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, updated_at = now()`, "connector");
  cache.delete(id);
  try {
    const events = readEvents(await download(url));
    cache.set(id, { at: Date.now(), events });
    await record(ctx, id, null);
    return { ok: true, events: events.length };
  } catch (e) {
    const err = e instanceof CalendarError ? e : new CalendarError("network", (e as Error).message);
    await record(ctx, id, err);
    return { ok: false, kind: err.kind };
  }
}

export type AgendaState =
  | { state: "none" }
  | { state: "ok"; events: AgendaEvent[]; label: string; fetchedAt: Date }
  | { state: "error"; kind: CalendarErrorKind; label: string; lastSuccessAt: Date | null };

/** Évènements de l'utilisateur (cache 10 min ; `force` pour relire). Une erreur n'efface pas la dernière lecture réussie en cache. */
export async function loadAgenda(ctx: DbContext, force = false): Promise<AgendaState> {
  const conn = await withUser(ctx, async (tx) => (await tx`SELECT id, status, config, last_success_at FROM connections WHERE provider = 'calendar' AND user_id = ${ctx.userId}`)[0]);
  if (!conn || conn.status === "deconnecte") return { state: "none" };
  const id = String(conn.id);
  const label = String((conn.config as { label?: string })?.label ?? "Agenda");
  const hit = cache.get(id);
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return { state: "ok", events: hit.events, label, fetchedAt: new Date(hit.at) };
  try {
    const url = await loadSecret(id);
    if (!url) throw new CalendarError("invalid", "adresse absente");
    const events = readEvents(await download(url));
    cache.set(id, { at: Date.now(), events });
    await record(ctx, id, null);
    return { state: "ok", events, label, fetchedAt: new Date() };
  } catch (e) {
    const err = e instanceof CalendarError ? e : new CalendarError("network", (e as Error).message);
    await record(ctx, id, err);
    if (hit) return { state: "ok", events: hit.events, label, fetchedAt: new Date(hit.at) };
    return { state: "error", kind: err.kind, label, lastSuccessAt: conn.last_success_at ? new Date(String(conn.last_success_at)) : null };
  }
}

/** Renomme l'agenda sans toucher à l'adresse enregistrée, puis relit les évènements. */
export async function renameCalendar(ctx: DbContext, label: string): Promise<AgendaState> {
  const n = await withUser(ctx, (tx) => tx`UPDATE connections SET config = jsonb_set(config, '{label}', to_jsonb(${label.trim().slice(0, 120) || "Agenda"}::text))
    WHERE provider = 'calendar' AND user_id = ${ctx.userId} AND status <> 'deconnecte'`);
  return n.count === 0 ? { state: "none" } : loadAgenda(ctx, true);
}

/** Déconnexion : statut « déconnecté » et effacement de l'adresse privée chiffrée (comme pour la messagerie). */
export async function disconnectCalendar(ctx: DbContext): Promise<boolean> {
  const rows = await withUser(ctx, (tx) => tx`UPDATE connections SET status = 'deconnecte' WHERE provider = 'calendar' AND user_id = ${ctx.userId} RETURNING id`);
  const id = rows[0]?.id ? String(rows[0].id) : null;
  if (!id) return false;
  cache.delete(id);
  await withSystem((tx) => tx`DELETE FROM connection_secrets WHERE connection_id = ${id}`, "connector");
  return true;
}

/** Premier et dernier jour (AAAA-MM-JJ, inclus) couverts par l'agenda chargé, pour signaler une période hors fenêtre. */
export function agendaRange(today: string): { first: string; last: string } {
  const at = (n: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  return { first: at(-WINDOW_BEFORE), last: at(WINDOW_DAYS) };
}
