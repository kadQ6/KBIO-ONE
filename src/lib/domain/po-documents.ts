import { z } from "zod";
import { D } from "@/lib/domain/money";

/**
 * Pièces du dossier d'achat (2026-12-18) : un document déposé sur une commande est lu (proposition), vérifié par un humain,
 * puis appliqué à la table de référence. Ce module est pur (aucun accès base) : schéma de lecture, normalisation des nombres
 * et dates, rapprochement des lignes avec la commande, propositions pré-remplies et contrôles d'écart.
 */

export const PO_DOC_TYPES = ["devis", "bon_commande", "facture", "preuve_paiement", "transport", "colisage", "bon_livraison", "autre"] as const;
export type PoDocType = (typeof PO_DOC_TYPES)[number];
/** Pièces réservées aux profils qui lisent les finances du projet (contrôlé aussi en base). */
export const FINANCE_DOC_TYPES: readonly PoDocType[] = ["facture", "preuve_paiement"];

const s = z.string().nullable();
/** Sortie structurée attendue du lecteur de documents (montants en texte décimal à point, dates AAAA-MM-JJ). */
export const poDocExtractionSchema = z.object({
  type_document: z.enum(PO_DOC_TYPES),
  numero: s.describe("Numéro du document : n° de facture, de devis, de bon de commande, de LTA/AWB ou BL, de bon de livraison, référence du virement"),
  reference_commande: s.describe("Référence de NOTRE commande citée sur le document (PO, « votre commande », « your order »)"),
  reference_fournisseur: s.describe("Référence de confirmation ou de commande chez le fournisseur"),
  date_document: s, date_echeance: s,
  emetteur: s, devise: s.describe("Code ISO 4217 (EUR, USD, DJF…)"),
  montant_ht: s, montant_tva: s, montant_ttc: s,
  lignes: z.array(z.object({
    reference: s, designation: z.string(), quantite: s, unite: s, prix_unitaire: s.describe("Prix unitaire HT avant remise"),
    remise_pct: s, tva_pct: s,
  })),
  paiement: z.object({
    montant: s, date: s, mode: z.enum(["virement", "cheque", "especes", "carte", "compensation", "autre"]).nullable(),
    reference: s, donneur_ordre: s, beneficiaire: s,
  }).nullable(),
  transport: z.object({
    mode: z.enum(["aerien", "maritime", "routier", "coursier", "enlevement"]).nullable(),
    transitaire: s, numero_lta_bl: s, date_expedition: s, date_arrivee_prevue: s, date_arrivee: s,
    statut_douane: z.enum(["sans_objet", "en_douane", "dedouane"]).nullable(),
    nombre_colis: s, poids_brut_kg: s, poids_taxable_kg: s, volume_m3: s,
    colis: z.array(z.object({ numero: s, dimensions_cm: s, poids_kg: s, contenu: s })),
  }).nullable(),
  elements_incertains: z.array(z.string()),
});
export type PoDocExtraction = z.infer<typeof poDocExtractionSchema>;

/* ------------------------------------------------------------------ Normalisation */

/** Nombre lu sur un document (« 1 680,00 », « 1,680.00 », « 1.680,00 € ») → texte décimal à point, ou null si illisible. */
export function parseAmount(v: string | null | undefined): string | null {
  if (v == null) return null;
  let t = String(v).replace(/[\s\u00a0\u202f]/g, "").replace(/[^\d,.-]/g, "");
  if (!t || !/\d/.test(t)) return null;
  const lastComma = t.lastIndexOf(","), lastDot = t.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // Le dernier séparateur est le séparateur décimal
    t = lastComma > lastDot ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  } else if (lastComma >= 0) {
    // « 1,680 » (milliers) vs « 12,5 » (décimal) : 3 chiffres après une seule virgule = milliers
    const parts = t.split(",");
    t = parts.length > 2 || (parts.length === 2 && parts[1]!.length === 3 && parts[0]!.length <= 3 && parts[0] !== "0") ? parts.join("") : t.replace(",", ".");
  } else if ((t.match(/\./g) ?? []).length > 1) {
    t = t.replace(/\./g, "");
  }
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return D(t).toString();
}

/** Date lue (AAAA-MM-JJ, JJ/MM/AAAA, JJ.MM.AAAA, JJ-MM-AAAA) → AAAA-MM-JJ valide, sinon null. */
export function parseDay(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = String(v).trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (r) { y = +r[1]!; m = +r[2]!; d = +r[3]!; } else {
    r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(t);
    if (!r) return null;
    d = +r[1]!; m = +r[2]!; y = +r[3]!; if (y < 100) y += 2000;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d || y < 2000 || y > 2100) return null;
  return dt.toISOString().slice(0, 10);
}

/** Référence comparée sans espaces, tirets, points ni casse (même règle que le contrôle commande / facture). */
export const normRef = (v: string | null | undefined) => (v ?? "").toUpperCase().replace(/[\s\-_./]/g, "");
const words = (v: string) => new Set(v.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 2));

/* ------------------------------------------------------------------ Rapprochement des lignes */

export type PoLineRef = { id: string; line_no: number; reference: string | null; designation: string; quantity: string; unit_price: string; tax_pct?: string; received_qty?: string };
export type DocLine = PoDocExtraction["lignes"][number];
export type LineMatch = {
  index: number;
  doc: { reference: string | null; designation: string; quantity: string | null; unit_price: string | null; discount_pct: string | null; tax_pct: string | null; unit: string | null };
  po_line_id: string | null;
  method: "reference" | "designation" | null;
  /** Écarts avec la ligne de commande (quantité, prix net de remise). */
  qtyDiff: boolean; priceDiff: boolean;
};

/**
 * Rapproche chaque ligne du document d'une ligne de commande : référence normalisée d'abord, sinon désignation
 * (au moins la moitié des mots significatifs en commun, et seulement si une seule ligne correspond). Une ligne de commande
 * n'est attribuée qu'une fois. Une ligne non rapprochée reste à affecter par l'utilisateur — jamais deviné au hasard.
 */
export function matchLines(po: PoLineRef[], doc: DocLine[]): LineMatch[] {
  const used = new Set<string>();
  return doc.map((l, index) => {
    const d = {
      reference: l.reference?.trim() || null, designation: l.designation.trim(), unit: l.unite?.trim() || null,
      quantity: parseAmount(l.quantite), unit_price: parseAmount(l.prix_unitaire), discount_pct: parseAmount(l.remise_pct), tax_pct: parseAmount(l.tva_pct),
    };
    let hit: PoLineRef | undefined, method: LineMatch["method"] = null;
    const ref = normRef(d.reference);
    if (ref) {
      hit = po.find((p) => !used.has(p.id) && p.reference && normRef(p.reference) === ref)
        ?? po.find((p) => !used.has(p.id) && ref.length >= 5 && normRef(p.designation).includes(ref));
      if (hit) method = "reference";
    }
    if (!hit) {
      const w = words(d.designation);
      const cands = po.filter((p) => {
        if (used.has(p.id) || w.size === 0) return false;
        const pw = words(p.designation);
        const common = [...w].filter((x) => pw.has(x)).length;
        return common >= Math.max(1, Math.ceil(Math.min(w.size, pw.size) / 2));
      });
      if (cands.length === 1) { hit = cands[0]; method = "designation"; }
    }
    if (hit) used.add(hit.id);
    const net = d.unit_price ? D(d.unit_price).mul(D(100).minus(d.discount_pct ?? 0)).div(100) : null;
    return {
      index, doc: d, po_line_id: hit?.id ?? null, method,
      qtyDiff: !!hit && d.quantity !== null && !D(d.quantity).eq(hit.quantity),
      priceDiff: !!hit && net !== null && net.minus(hit.unit_price).abs().gt(0.005),
    };
  });
}

/* ------------------------------------------------------------------ Propositions pré-remplies */

export type PoContext = { currency: string; reference: string; supplierRef: string | null; totalTtc: string; paid: string; lines: PoLineRef[] };

export type InvoiceProposal = {
  number: string; issue_date: string; due_date: string;
  lines: { po_line_id: string; reference: string; description: string; quantity: string; unit_price: string; discount_pct: string; tax_pct: string }[];
  /** Totaux lus sur le document, pour contrôle avec le total recalculé ligne à ligne. */
  read_ht: string | null; read_tva: string | null;
};
export type PaymentProposal = { amount: string; paid_on: string; method: string; reference: string };
export type ShippingProposal = {
  shipping_mode: string; forwarder: string; tracking_ref: string; shipped_on: string; eta: string; customs_status: string; arrived_on: string;
  package_count: string; gross_weight_kg: string; chargeable_weight_kg: string; volume_m3: string;
  packing_list: { numero: string; dimensions_cm: string; poids_kg: string; contenu: string }[];
};
export type ReceiptProposal = { received_on: string; lines: { po_line_id: string; quantity: string; max: string }[] };
export type OrderProposal = {
  supplier_ref: string; ordered_on: string;
  /** Lignes à reprendre sur la commande tant qu'elle est au statut « demande » (sinon : écarts affichés seulement). */
  lines: { reference: string; designation: string; quantity: string; unit: string; unit_price: string; tax_pct: string }[];
};

const str = (v: string | null | undefined) => v ?? "";

/** Contrôles affichés à la vérification : devise, référence de commande, total, lignes non rapprochées ou en écart. */
export type DocCheck = { key: string; tone: "ok" | "warn" | "danger"; values?: Record<string, string> };

export function docChecks(ex: PoDocExtraction, ctx: PoContext, matches: LineMatch[]): DocCheck[] {
  const out: DocCheck[] = [];
  const ccy = ex.devise?.trim().toUpperCase();
  if (ccy && /^[A-Z]{3}$/.test(ccy) && ccy !== ctx.currency) out.push({ key: "currency", tone: "danger", values: { doc: ccy, po: ctx.currency } });
  const refs = [ex.reference_commande, ex.numero, ex.reference_fournisseur].map(normRef).filter(Boolean);
  if (ex.reference_commande && !refs.some((r) => r.includes(normRef(ctx.reference)) || normRef(ctx.reference).includes(r)))
    out.push({ key: "poRef", tone: "warn", values: { doc: ex.reference_commande, po: ctx.reference } });
  const unmatched = matches.filter((m) => !m.po_line_id).length;
  if (unmatched) out.push({ key: "unmatched", tone: "warn", values: { n: String(unmatched) } });
  const diffs = matches.filter((m) => m.qtyDiff || m.priceDiff).length;
  if (diffs) out.push({ key: "lineDiffs", tone: "warn", values: { n: String(diffs) } });
  const ttc = parseAmount(ex.montant_ttc);
  if (["facture", "devis", "bon_commande"].includes(ex.type_document) && ttc && D(ctx.totalTtc).gt(0) && D(ttc).minus(ctx.totalTtc).abs().gt(0.01))
    out.push({ key: "total", tone: D(ttc).gt(ctx.totalTtc) ? "danger" : "warn", values: { doc: ttc, po: D(ctx.totalTtc).toFixed(2) } });
  for (const u of ex.elements_incertains.slice(0, 10)) out.push({ key: "uncertain", tone: "warn", values: { text: u.slice(0, 300) } });
  if (!out.some((c) => c.tone !== "ok")) out.push({ key: "consistent", tone: "ok" });
  return out;
}

export function invoiceProposal(ex: PoDocExtraction, matches: LineMatch[], ctx: PoContext): InvoiceProposal {
  return {
    number: str(ex.numero), issue_date: str(parseDay(ex.date_document)), due_date: str(parseDay(ex.date_echeance)),
    lines: matches.map((m) => {
      const pl = ctx.lines.find((l) => l.id === m.po_line_id);
      return {
        po_line_id: m.po_line_id ?? "", reference: str(m.doc.reference ?? pl?.reference), description: m.doc.designation || str(pl?.designation),
        quantity: str(m.doc.quantity ?? pl?.quantity), unit_price: str(m.doc.unit_price ?? pl?.unit_price),
        discount_pct: str(m.doc.discount_pct) || "0", tax_pct: str(m.doc.tax_pct ?? pl?.tax_pct) || "0",
      };
    }),
    read_ht: parseAmount(ex.montant_ht), read_tva: parseAmount(ex.montant_tva),
  };
}

export function paymentProposal(ex: PoDocExtraction, ctx: PoContext): PaymentProposal {
  const p = ex.paiement;
  const rest = D(ctx.totalTtc).minus(ctx.paid);
  return {
    amount: str(parseAmount(p?.montant) ?? parseAmount(ex.montant_ttc)) || (rest.gt(0) ? rest.toFixed(2) : ""),
    paid_on: str(parseDay(p?.date) ?? parseDay(ex.date_document)), method: p?.mode ?? "virement",
    reference: str(p?.reference ?? ex.numero),
  };
}

export function shippingProposal(ex: PoDocExtraction): ShippingProposal {
  const t = ex.transport;
  const int = (v: string | null | undefined) => { const n = parseAmount(v); return n && D(n).isInteger() && D(n).gte(0) ? D(n).toFixed(0) : ""; };
  return {
    shipping_mode: t?.mode ?? "", forwarder: str(t?.transitaire), tracking_ref: str(t?.numero_lta_bl ?? (ex.type_document === "transport" ? ex.numero : null)),
    shipped_on: str(parseDay(t?.date_expedition)), eta: str(parseDay(t?.date_arrivee_prevue)), customs_status: t?.statut_douane ?? "",
    arrived_on: str(parseDay(t?.date_arrivee)),
    package_count: int(t?.nombre_colis) || (t?.colis.length ? String(t.colis.length) : ""),
    gross_weight_kg: str(parseAmount(t?.poids_brut_kg)), chargeable_weight_kg: str(parseAmount(t?.poids_taxable_kg)), volume_m3: str(parseAmount(t?.volume_m3)),
    packing_list: (t?.colis ?? []).slice(0, 500).map((c) => ({ numero: str(c.numero), dimensions_cm: str(c.dimensions_cm), poids_kg: str(parseAmount(c.poids_kg)), contenu: str(c.contenu) })),
  };
}

/** Bon de livraison : quantités livrées par ligne, plafonnées au reste à recevoir (jamais plus que commandé). */
export function receiptProposal(ex: PoDocExtraction, matches: LineMatch[], ctx: PoContext): ReceiptProposal {
  const lines = ctx.lines.map((pl) => {
    const rest = D(pl.quantity).minus(pl.received_qty ?? 0);
    const got = matches.filter((m) => m.po_line_id === pl.id).reduce((a, m) => a.plus(m.doc.quantity ?? 0), D(0));
    return { po_line_id: pl.id, quantity: (got.gt(rest) ? rest : got).gt(0) ? (got.gt(rest) ? rest : got).toString() : "", max: rest.toString() };
  }).filter((l) => D(l.max).gt(0));
  return { received_on: str(parseDay(ex.date_document)), lines };
}

export function orderProposal(ex: PoDocExtraction): OrderProposal {
  return {
    supplier_ref: str(ex.reference_fournisseur ?? (ex.type_document === "bon_commande" ? ex.numero : null)),
    ordered_on: str(parseDay(ex.date_document)),
    lines: ex.lignes.map((l) => {
      const pu = parseAmount(l.prix_unitaire), rem = parseAmount(l.remise_pct);
      return {
        reference: str(l.reference?.trim()), designation: l.designation.trim(), quantity: str(parseAmount(l.quantite)), unit: str(l.unite),
        unit_price: pu ? D(pu).mul(D(100).minus(rem ?? 0)).div(100).toDecimalPlaces(4).toString() : "", tax_pct: str(parseAmount(l.tva_pct)) || "0",
      };
    }).filter((l) => l.designation),
  };
}

/** Proposition vide (pas d'IA, ou lecture impossible) : l'utilisateur saisit à partir de la pièce, pré-rempli avec la commande. */
export function emptyExtraction(type: PoDocType): PoDocExtraction {
  return {
    type_document: type, numero: null, reference_commande: null, reference_fournisseur: null, date_document: null, date_echeance: null,
    emetteur: null, devise: null, montant_ht: null, montant_tva: null, montant_ttc: null, lignes: [], paiement: null, transport: null, elements_incertains: [],
  };
}

/** Facture sans lignes lues : une ligne par ligne de commande (reste à facturer = quantité commandée), à ajuster. */
export function invoiceFromOrder(ctx: PoContext): InvoiceProposal["lines"] {
  return ctx.lines.map((l) => ({ po_line_id: l.id, reference: str(l.reference), description: l.designation, quantity: l.quantity, unit_price: l.unit_price, discount_pct: "0", tax_pct: str(l.tax_pct) || "0" }));
}
