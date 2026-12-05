/** K'Inbox : suggestions de rattachement déterministes (aucune décision automatique). */

export const INBOX_STATUSES = ["a_traiter", "rattache", "ignore"] as const;
export const INBOX_SOURCES = ["email", "fichier", "texte"] as const;
export const LINK_PROVIDERS = ["drive", "asana", "calendar", "autre"] as const;
export type LinkProvider = (typeof LINK_PROVIDERS)[number];

/** Domaines de messagerie grand public : jamais utilisés pour deviner une organisation. */
const PUBLIC_DOMAINS = new Set(["gmail.com", "googlemail.com", "yahoo.com", "yahoo.fr", "hotmail.com", "hotmail.fr", "outlook.com", "outlook.fr",
  "live.com", "live.fr", "msn.com", "icloud.com", "me.com", "orange.fr", "wanadoo.fr", "free.fr", "sfr.fr", "laposte.net", "aol.com", "proton.me", "protonmail.com"]);

export function emailOf(s: string | null | undefined): string | null {
  if (!s) return null;
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(s) ?? /([^\s<>"',;]+@[^\s<>"',;]+\.[a-z]{2,})/i.exec(s);
  return m ? m[1]!.toLowerCase() : null;
}

export function domainOf(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = v.trim().toLowerCase();
  const d = s.includes("@") ? s.split("@").pop()! : s.replace(/^[a-z]+:\/\//, "").split(/[/:?#]/)[0]!.replace(/^www\./, "");
  return d && d.includes(".") ? d : null;
}

/** Liste d'adresses saisie librement (virgule, point-virgule, retour ligne) → adresses valides, sans doublon. */
export function parseAddressList(s: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [], invalid: string[] = [];
  for (const raw of s.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const e = emailOf(raw) ?? (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) ? raw.toLowerCase() : null);
    if (e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { if (!valid.includes(e)) valid.push(e); } else invalid.push(raw);
  }
  return { valid, invalid };
}

export function detectLinkProvider(url: string): LinkProvider {
  const h = domainOf(url) ?? "";
  if (h === "drive.google.com" || h === "docs.google.com") return "drive";
  if (h === "app.asana.com" || h.endsWith(".asana.com")) return "asana";
  if (h === "calendar.google.com") return "calendar";
  return "autre";
}

export interface SuggestRefs {
  projects: { id: string; code: string; title: string; client_org_id: string | null; active: boolean }[];
  organizations: { id: string; name: string; website: string | null; email: string | null }[];
  contacts: { id: string; email: string | null; organization_id: string | null; name: string }[];
  equipment: { id: string; code: string; serial_number: string | null; project_ids: string[] }[];
}
export interface SuggestInput { subject?: string | null; body?: string | null; sender?: string | null; filenames?: string[] }
export type Reason = { kind: "code" | "equipment" | "contact" | "domain"; value: string };
export interface Suggestion {
  projects: { id: string; score: number; reasons: Reason[] }[];
  organization_id: string | null;
  contact_id: string | null;
  equipment_ids: string[];
  confidence: "haute" | "moyenne" | "faible" | "aucune";
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasToken = (hay: string, token: string) => token.length >= 3 && new RegExp(`(^|[^A-Za-z0-9])${esc(token)}($|[^A-Za-z0-9])`, "i").test(hay);

export function suggest(input: SuggestInput, refs: SuggestRefs): Suggestion {
  const hay = [input.subject, input.body?.slice(0, 50_000), ...(input.filenames ?? [])].filter(Boolean).join("\n");
  const scores = new Map<string, { score: number; reasons: Reason[] }>();
  const add = (pid: string, n: number, r: Reason) => {
    const s = scores.get(pid) ?? { score: 0, reasons: [] };
    if (!s.reasons.some((x) => x.kind === r.kind && x.value === r.value)) { s.score += n; s.reasons.push(r); }
    scores.set(pid, s);
  };
  for (const p of refs.projects) if (hasToken(hay, p.code)) add(p.id, 100, { kind: "code", value: p.code });

  const equipment_ids: string[] = [];
  for (const e of refs.equipment) {
    if (hasToken(hay, e.code) || (e.serial_number && e.serial_number.length >= 5 && hasToken(hay, e.serial_number))) {
      equipment_ids.push(e.id);
      for (const pid of e.project_ids) add(pid, 50, { kind: "equipment", value: e.code });
    }
  }

  const from = emailOf(input.sender);
  const contact = from ? refs.contacts.find((c) => c.email?.toLowerCase() === from) ?? null : null;
  let organization_id = contact?.organization_id ?? null;
  const viaOrg = (orgId: string, n: number, r: Reason) => {
    for (const p of refs.projects) if (p.active && p.client_org_id === orgId) add(p.id, n, r);
  };
  if (contact?.organization_id) viaOrg(contact.organization_id, 30, { kind: "contact", value: contact.name });
  const dom = domainOf(from);
  if (!organization_id && dom && !PUBLIC_DOMAINS.has(dom)) {
    const org = refs.organizations.find((o) => domainOf(o.website) === dom || domainOf(o.email) === dom);
    if (org) { organization_id = org.id; viaOrg(org.id, 20, { kind: "domain", value: dom }); }
  }

  const projects = [...scores.entries()].map(([id, s]) => ({ id, ...s })).sort((a, b) => b.score - a.score).slice(0, 3);
  const top = projects[0]?.score ?? 0;
  const tie = projects.length > 1 && projects[1]!.score === top;
  const confidence = top >= 100 && !tie ? "haute" : top >= 50 && !tie ? "moyenne" : top > 0 ? "faible" : "aucune";
  return { projects, organization_id, contact_id: contact?.id ?? null, equipment_ids, confidence };
}

/** Objet de réponse : « Re: » une seule fois. */
export const replySubject = (s: string | null | undefined) => (/^\s*(re|ré)\s*:/i.test(s ?? "") ? String(s) : `Re: ${s ?? ""}`.trim());
