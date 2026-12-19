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

/* ------------------------------------------------ Issues K'Inbox (2026-12-11) : classification + extraction, validation humaine */
/** Valeur de liste « + Nouveau… » (K'Inbox › issue) : la fiche est créée à la validation à partir du nom saisi. */
export const INBOX_NEW = "__new__";
export const INBOX_OUTCOMES = ["prospect", "devis_fournisseur", "facture", "action_projet", "rapport_technique", "depense"] as const;
export type InboxOutcome = (typeof INBOX_OUTCOMES)[number];

export interface ClassifyInput extends SuggestInput { senderKinds?: string[]; mimeTypes?: string[] }
export interface Extracted { amount: string | null; currency: string | null; date: string | null; number: string | null; taxAmount: string | null }
export interface Classification { outcome: InboxOutcome; scores: Record<InboxOutcome, number>; reasons: string[]; confidence: "haute" | "moyenne" | "faible"; extracted: Extracted }

const RULES: { outcome: InboxOutcome; words: RegExp; weight: number }[] = [
  { outcome: "facture", words: /\b(facture|invoice|avoir|credit note|échéance de paiement|montant (?:ttc|dû)|net à payer|rib|iban)\b/i, weight: 3 },
  { outcome: "devis_fournisseur", words: /\b(devis|quotation|quote|offre de prix|proposition commerciale|pro ?forma|cotation|price list|liste de prix)\b/i, weight: 3 },
  { outcome: "prospect", words: /\b(appel d'offres?|avis d'appel|dao|rfp|rfq|tender|demande de prix|consultation|cahier des charges|besoin|manifestation d'intérêt|expression of interest|projet d'équipement)\b/i, weight: 3 },
  { outcome: "rapport_technique", words: /\b(rapport|compte[- ]rendu|pv|procès[- ]verbal|intervention|maintenance|contrôle qualité|mesures?|étalonnage|calibration|mise en service|panne)\b/i, weight: 2 },
  { outcome: "depense", words: /\b(ticket|reçu|receipt|note de frais|taxi|uber|hôtel|hotel|restaurant|carburant|péage|billet|boarding pass|parking)\b/i, weight: 3 },
  { outcome: "action_projet", words: /\b(merci de|pourriez[- ]vous|à faire|urgent|relance|rappel|réunion|planning|délai|livraison prévue|action)\b/i, weight: 1 },
];

/** Montant le plus probable : après « total / TTC / net à payer », sinon le plus grand montant suivi d'une devise. */
export function extractFields(text: string): Extracted {
  const cur = (s: string) => (/€|eur/i.test(s) ? "EUR" : /\$|usd/i.test(s) ? "USD" : /xof|fcfa|cfa/i.test(s) ? "XOF" : /gbp|£/i.test(s) ? "GBP" : /mad|dh\b/i.test(s) ? "MAD" : null);
  const num = (s: string) => {
    const t = s.replace(/[\s  ]/g, "");
    const n = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
    return /^\d+(\.\d{1,2})?$/.test(n) ? n : null;
  };
  const AMT = "(\\d{1,3}(?:[\\s\\u00a0\\u202f.,]\\d{3})*(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)";
  const CUR = "(€|eur(?:os?)?|usd|\\$|xof|fcfa|cfa|gbp|£|mad)";
  let amount: string | null = null, currency: string | null = null, taxAmount: string | null = null;
  const total = new RegExp(`(?:total\\s*(?:ttc)?|montant\\s*ttc|net\\s*à\\s*payer|amount\\s*due|total\\s*due)\\s*[:=]?\\s*${CUR}?\\s*${AMT}\\s*${CUR}?`, "i").exec(text);
  if (total) { amount = num(total[2]!); currency = cur(`${total[1] ?? ""}${total[3] ?? ""}`); }
  if (!amount) {
    let best = -1;
    for (const m of text.matchAll(new RegExp(`${AMT}\\s*${CUR}|${CUR}\\s*${AMT}`, "gi"))) {
      const v = num(m[1] ?? m[4] ?? ""); if (v && Number(v) > best) { best = Number(v); amount = v; currency = cur(m[2] ?? m[3] ?? ""); }
    }
  }
  const tva = new RegExp(`(?:tva|vat)(?:\\s*\\d{1,2}(?:[.,]\\d)?\\s*%)?\\s*[:=]?\\s*${CUR}?\\s*${AMT}`, "i").exec(text);
  if (tva) taxAmount = num(tva[2]!);
  const d = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(text) ?? null;
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  const date = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : d && Number(d[2]) <= 12 && Number(d[1]) <= 31 ? `${d[3]}-${d[2]!.padStart(2, "0")}-${d[1]!.padStart(2, "0")}` : null;
  const n = /\b(?:facture|invoice|devis|quote|n°|no\.?|réf\.?|ref\.?)\s*(?:n°|no\.?|#|:)?\s*([A-Z0-9][A-Z0-9/_-]{2,30})\b/i.exec(text);
  return { amount, currency, date, number: n ? n[1]!.toUpperCase() : null, taxAmount };
}

/** Classe un élément entrant parmi les 6 issues (proposition uniquement : l'utilisateur valide ou choisit une autre issue). */
export function classifyInbox(input: ClassifyInput): Classification {
  const text = [input.subject, input.body?.slice(0, 20_000), ...(input.filenames ?? [])].filter(Boolean).join("\n");
  const scores = Object.fromEntries(INBOX_OUTCOMES.map((o) => [o, 0])) as Record<InboxOutcome, number>;
  const reasons: string[] = [];
  for (const r of RULES) {
    const m = r.words.exec(text);
    if (m) { scores[r.outcome] += r.weight; reasons.push(`${r.outcome}:${m[0].toLowerCase()}`); }
  }
  const files = (input.filenames ?? []).map((f) => f.toLowerCase());
  const mimes = input.mimeTypes ?? [];
  if (files.some((f) => /\.(xlsx|xls|csv)$/.test(f))) { scores.devis_fournisseur += 2; reasons.push("devis_fournisseur:tableur"); }
  if (mimes.some((m) => m.startsWith("image/")) || files.some((f) => /\.(jpe?g|png|webp|heic)$/.test(f))) { scores.depense += 1; scores.rapport_technique += 1; reasons.push("photo"); }
  const kinds = input.senderKinds ?? [];
  if (kinds.some((k) => k === "fournisseur" || k === "fabricant")) { scores.devis_fournisseur += 1; scores.facture += 1; reasons.push("expéditeur:fournisseur"); }
  if (kinds.some((k) => k === "client" || k === "hopital" || k === "bailleur")) { scores.prospect += 1; scores.action_projet += 1; reasons.push("expéditeur:client"); }
  const ranked = [...INBOX_OUTCOMES].sort((a, b) => scores[b] - scores[a] || INBOX_OUTCOMES.indexOf(a) - INBOX_OUTCOMES.indexOf(b));
  const top = ranked[0]!, second = ranked[1]!;
  const outcome: InboxOutcome = scores[top] === 0 ? "action_projet" : top;
  const gap = scores[top] - scores[second];
  const confidence = scores[top] >= 4 && gap >= 2 ? "haute" : scores[top] >= 2 && gap >= 1 ? "moyenne" : "faible";
  return { outcome, scores, reasons, confidence, extracted: extractFields(text) };
}
