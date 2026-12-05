import ICAL from "ical.js";

/**
 * Agenda en lecture seule via l'adresse iCal privée d'un calendrier (Google Agenda, Outlook, iCloud).
 * Fonctions pures : validation de l'adresse et lecture des évènements sur une fenêtre de dates (récurrences et exceptions comprises).
 */

/** Hôtes autorisés : uniquement les services d'agenda officiels (pas d'adresse arbitraire → pas de SSRF). */
const ALLOWED = [/^calendar\.google\.com$/, /^outlook\.office365\.com$/, /^outlook\.live\.com$/, /^(p\d+-)?caldav\.icloud\.com$/, /^([a-z0-9-]+\.)?icloud\.com$/];

export class CalendarUrlError extends Error {}

/** Normalise l'adresse (webcal:// → https://) et refuse tout hôte hors liste ou tout schéma non chiffré. */
export function normalizeIcsUrl(raw: string): string {
  const v = raw.trim().replace(/^webcal:\/\//i, "https://");
  let u: URL;
  try { u = new URL(v); } catch { throw new CalendarUrlError("invalid"); }
  if (u.protocol !== "https:" || u.username || u.password || u.port) throw new CalendarUrlError("invalid");
  if (!ALLOWED.some((re) => re.test(u.hostname.toLowerCase()))) throw new CalendarUrlError("host");
  return u.toString();
}

/** Adresse masquée pour l'affichage (l'adresse privée donne accès au calendrier : ne jamais l'afficher en entier). */
export function maskIcsUrl(url: string): string {
  try { const u = new URL(url); return `${u.hostname}/…/${u.pathname.split("/").pop() ?? ""}`; } catch { return "—"; }
}

export interface AgendaEvent {
  uid: string;
  title: string;
  location: string | null;
  allDay: boolean;
  /** ISO 8601 (instant) ; pour une journée entière : date AAAA-MM-JJ */
  start: string;
  end: string;
}

const MAX_OCCURRENCES_PER_EVENT = 500;

/** Évènements qui chevauchent [from, to[, triés par début. Les évènements annulés sont ignorés. */
export function parseIcsEvents(ics: string, from: Date, to: Date, limit = 100): AgendaEvent[] {
  const root = new ICAL.Component(ICAL.parse(ics));
  for (const tz of root.getAllSubcomponents("vtimezone")) {
    try { ICAL.TimezoneService.register(new ICAL.Timezone(tz)); } catch { /* fuseau illisible : heure flottante */ }
  }
  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  for (const v of root.getAllSubcomponents("vevent")) {
    const ev = new ICAL.Event(v);
    if (ev.isRecurrenceException()) exceptions.push(ev); else masters.set(ev.uid, ev);
  }
  for (const ex of exceptions) masters.get(ex.uid)?.relateException(ex);

  const out: AgendaEvent[] = [];
  const push = (item: ICAL.Event, s: ICAL.Time, e: ICAL.Time, key: string) => {
    if (String(item.component.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED") return;
    const allDay = s.isDate;
    const startD = s.toJSDate(), endD = (e ?? s).toJSDate();
    if (!(endD > from && startD < to) && !(allDay && startD >= from && startD < to)) return;
    out.push({
      uid: key,
      title: item.summary?.trim() || "(sans titre)",
      location: item.location?.trim() || null,
      allDay,
      start: allDay ? s.toString().slice(0, 10) : startD.toISOString(),
      end: allDay ? (e ?? s).toString().slice(0, 10) : endD.toISOString(),
    });
  };

  for (const ev of masters.values()) {
    if (!ev.startDate) continue;
    if (!ev.isRecurring()) { push(ev, ev.startDate, ev.endDate, ev.uid); continue; }
    const it = ev.iterator();
    for (let n = 0, next = it.next(); next && n < MAX_OCCURRENCES_PER_EVENT; next = it.next(), n++) {
      if (next.toJSDate() >= to) break;
      const d = ev.getOccurrenceDetails(next);
      push(d.item, d.startDate, d.endDate, `${ev.uid}:${next.toString()}`);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title)).slice(0, limit);
}
