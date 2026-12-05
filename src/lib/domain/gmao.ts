/** GMAO par projet : calculs purs (planning préventif, indicateurs, délais, budget). Partagé client/serveur. */

export const WO_PRIORITIES = ["urgente", "haute", "normale", "basse"] as const;
export const WO_STATUSES = ["demande", "planifie", "en_cours", "resolu", "cloture", "rejete"] as const;
export const WO_OPEN = ["demande", "planifie", "en_cours"] as const;
export const COST_CATEGORIES = ["main_oeuvre", "pieces", "sous_traitance", "contrats", "autre"] as const;
export const COST_NATURES = ["preventif", "correctif", "autre"] as const;
export type WoPriority = (typeof WO_PRIORITIES)[number];
export type WoStatus = (typeof WO_STATUSES)[number];
export type CostCategory = (typeof COST_CATEGORIES)[number];

/** Transitions autorisées — miroir de app.work_order_guard (SQL). */
export const WO_TRANSITIONS: Record<WoStatus, WoStatus[]> = {
  demande: ["planifie", "en_cours", "rejete"],
  planifie: ["en_cours", "rejete"],
  en_cours: ["resolu"],
  resolu: ["cloture", "en_cours"],
  cloture: [],
  rejete: [],
};

export interface GmaoTargets { urgente: number; haute: number; normale: number; basse: number }
export const DEFAULT_TARGETS: GmaoTargets = { urgente: 4, haute: 24, normale: 72, basse: 168 };

const HOUR = 3_600_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Ajoute n mois à une date AAAA-MM-JJ (fin de mois bornée : 31/01 + 1 mois = 28 ou 29/02). */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return iso(target);
}

/** Échéances d'un plan dans l'année : prochaine échéance puis tous les `periodicity` mois (les échéances passées réalisées sont les interventions). */
export function planOccurrences(nextDue: string, periodicityMonths: number, year: number): string[] {
  const out: string[] = [];
  for (let k = 0, d = nextDue; d.slice(0, 4) <= String(year) && k < 1200; k++, d = addMonths(nextDue, k * periodicityMonths)) {
    if (d.slice(0, 4) === String(year)) out.push(d);
  }
  return out;
}

export type CellState = "done" | "late" | "planned";
/**
 * Grille annuelle (12 mois) d'un équipement/plan : réalisé (intervention préventive terminée/validée dans le mois),
 * en retard (échéance passée non réalisée), prévu (échéance à venir).
 */
export function planningRow(occurrences: string[], doneDays: string[], year: number, today: string): (CellState | null)[] {
  const cells: (CellState | null)[] = Array(12).fill(null);
  for (const d of doneDays) if (d.slice(0, 4) === String(year)) cells[Number(d.slice(5, 7)) - 1] = "done";
  for (const d of occurrences) {
    const m = Number(d.slice(5, 7)) - 1;
    if (cells[m] === "done") continue;
    cells[m] = d < today ? "late" : "planned";
  }
  return cells;
}

/** Bornes d'analyse d'une année : du 1er janvier à aujourd'hui (année en cours) ou au 31 décembre. */
export function periodOf(year: number, now: Date): { start: Date; end: Date; hours: number } {
  const start = new Date(Date.UTC(year, 0, 1));
  const endOfYear = new Date(Date.UTC(year + 1, 0, 1));
  const end = now < endOfYear ? (now > start ? now : start) : endOfYear;
  return { start, end, hours: Math.max(0, (end.getTime() - start.getTime()) / HOUR) };
}

export interface WoLite {
  priority: WoPriority; status: WoStatus; equipment_down: boolean; equipment_id: string | null;
  reported_at: Date; acknowledged_at: Date | null; resolved_at: Date | null;
}

/** Heures d'arrêt d'une demande comprises dans la période (signalement → résolution, ou maintenant si non résolue). */
export function downtimeHours(w: WoLite, start: Date, end: Date): number {
  if (!w.equipment_down || w.status === "rejete") return 0;
  const a = Math.max(w.reported_at.getTime(), start.getTime());
  const b = Math.min((w.resolved_at ?? end).getTime(), end.getTime());
  return b > a ? (b - a) / HOUR : 0;
}

export const targetOf = (p: WoPriority, t: GmaoTargets) => t[p];

/** Demande ouverte hors délai : âge depuis le signalement supérieur au délai cible de sa priorité. */
export function isLate(w: WoLite, t: GmaoTargets, now: Date): boolean {
  if (!(WO_OPEN as readonly string[]).includes(w.status)) return false;
  return (now.getTime() - w.reported_at.getTime()) / HOUR > targetOf(w.priority, t);
}

export interface GmaoKpis {
  equipmentCount: number; inServiceBase: number; down: number;
  openOrders: number; lateOrders: number;
  availability: number | null; downtimeHours: number;
  failures: number; mtbfHours: number | null; mttrHours: number | null;
  responseHours: number | null; withinTargetRate: number | null;
  preventiveDone: number; preventiveLate: number; preventiveRate: number | null;
}

/**
 * Indicateurs d'une année :
 * - disponibilité = 1 − arrêts / (équipements suivis × heures de la période) ; arrêts = demandes « équipement à l'arrêt » ;
 * - MTBF = heures de fonctionnement / pannes signalées ; MTTR = moyenne signalement → résolution des pannes résolues ;
 * - délai de prise en charge = moyenne signalement → prise en charge ; respect = résolues dans le délai cible ;
 * - préventif = réalisés / (réalisés + échéances dépassées non réalisées).
 */
export function computeKpis(input: {
  year: number; now: Date; targets: GmaoTargets;
  equipment: { status: string }[]; orders: WoLite[];
  preventiveDone: number; preventiveLate: number;
}): GmaoKpis {
  const { start, end, hours } = periodOf(input.year, input.now);
  const tracked = input.equipment.filter((e) => !["reforme", "hors_service", "en_stock"].includes(e.status));
  const inPeriod = (d: Date) => d >= start && d < end;
  const orders = input.orders.filter((w) => w.status !== "rejete");
  const downtime = orders.reduce((a, w) => a + downtimeHours(w, start, end), 0);
  const capacity = tracked.length * hours;
  const failures = orders.filter((w) => w.equipment_down && inPeriod(w.reported_at));
  const repaired = failures.filter((w) => w.resolved_at);
  const acknowledged = orders.filter((w) => inPeriod(w.reported_at) && w.acknowledged_at);
  const resolved = orders.filter((w) => inPeriod(w.reported_at) && w.resolved_at);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const pDue = input.preventiveDone + input.preventiveLate;
  return {
    equipmentCount: input.equipment.length,
    inServiceBase: tracked.length,
    down: input.equipment.filter((e) => e.status === "en_panne").length,
    openOrders: input.orders.filter((w) => (WO_OPEN as readonly string[]).includes(w.status)).length,
    lateOrders: input.orders.filter((w) => isLate(w, input.targets, input.now)).length,
    availability: capacity > 0 ? Math.max(0, 1 - downtime / capacity) : null,
    downtimeHours: downtime,
    failures: failures.length,
    mtbfHours: failures.length ? Math.max(0, capacity - downtime) / failures.length : null,
    mttrHours: avg(repaired.map((w) => (w.resolved_at!.getTime() - w.reported_at.getTime()) / HOUR)),
    responseHours: avg(acknowledged.map((w) => (w.acknowledged_at!.getTime() - w.reported_at.getTime()) / HOUR)),
    withinTargetRate: resolved.length
      ? resolved.filter((w) => (w.resolved_at!.getTime() - w.reported_at.getTime()) / HOUR <= targetOf(w.priority, input.targets)).length / resolved.length
      : null,
    preventiveDone: input.preventiveDone,
    preventiveLate: input.preventiveLate,
    preventiveRate: pDue ? input.preventiveDone / pDue : null,
  };
}

/** Nature d'une intervention pour la répartition des coûts. */
export function natureOf(types: string[]): (typeof COST_NATURES)[number] {
  if (types.includes("corrective")) return "correctif";
  if (types.includes("preventive") || types.includes("controle")) return "preventif";
  return "autre";
}

// ---------------------------------------------------------------------------
// Référentiels : techniciens, protocoles / checklists, ECME et outillage
// ---------------------------------------------------------------------------
export const TOOL_KINDS = ["ecme", "outil"] as const;
export const TOOL_STATUSES = ["disponible", "en_etalonnage", "hors_service", "reforme"] as const;
export const CALIBRATION_RESULTS = ["conforme", "non_conforme"] as const;
export const PROTOCOL_ITEM_KINDS = ["check", "mesure"] as const;
export const CHECK_OUTCOMES = ["ok", "nok", "na"] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export type ToolValidity = "valide" | "bientot" | "expire" | "non_etalonne" | "indisponible" | "sans_objet";
/**
 * Validité d'un instrument à une date — miroir de app.intervention_tool_guard :
 * indisponible (hors service, réformé, en étalonnage) ; outil : sans objet ; ECME : échéance absente, dépassée, < 30 jours ou valide.
 */
export function toolValidity(t: { kind: string; status: string; calibration_due_on: string | null }, day: string, warnDays = 30): ToolValidity {
  if (t.status !== "disponible") return "indisponible";
  if (t.kind !== "ecme") return "sans_objet";
  if (!t.calibration_due_on) return "non_etalonne";
  const due = t.calibration_due_on.slice(0, 10);
  if (due < day) return "expire";
  const warn = new Date(Date.parse(`${day}T00:00:00Z`) + warnDays * 86_400_000).toISOString().slice(0, 10);
  return due <= warn ? "bientot" : "valide";
}
export const toolUsable = (v: ToolValidity) => v === "valide" || v === "bientot" || v === "sans_objet";

/** Avancement d'une checklist : points renseignés, obligatoires manquants, non-conformités. */
export function checklistProgress(items: { required: boolean; outcome: string | null }[]) {
  return {
    total: items.length,
    done: items.filter((i) => i.outcome).length,
    missing: items.filter((i) => i.required && !i.outcome).length,
    nok: items.filter((i) => i.outcome === "nok").length,
  };
}

/**
 * Coût main-d'œuvre d'une intervention : heures des intervenants × taux du technicien (à défaut, taux de la base) ;
 * sans intervenant saisi : durée de l'intervention × taux de la base. Heures sans taux : non valorisées.
 */
export function labourOf(
  itv: { duration_hours: number | null; workers: { hours: number; rate: number | null }[] }, baseRate: number | null,
): { hours: number; cost: number; unpricedHours: number } {
  const lines = itv.workers.length ? itv.workers.map((w) => ({ h: w.hours, r: w.rate ?? baseRate })) : [{ h: itv.duration_hours ?? 0, r: baseRate }];
  return lines.reduce((a, l) => ({
    hours: a.hours + l.h,
    cost: a.cost + (l.r === null ? 0 : l.h * l.r),
    unpricedHours: a.unpricedHours + (l.r === null ? l.h : 0),
  }), { hours: 0, cost: 0, unpricedHours: 0 });
}

// ---------------------------------------------------------------------------
// Logistique : stock par magasin, accessoires, atelier
// ---------------------------------------------------------------------------
export const ACCESSORY_STATUSES = ["present", "manquant", "defectueux", "remplace", "retire"] as const;
export const WORKSHOP_STATUSES = ["entree", "diagnostic", "en_reparation", "attente_pieces", "sorti"] as const;
export const WORKSHOP_OUTCOMES = ["repare", "irreparable", "sous_traite"] as const;
export type WorkshopStatus = (typeof WORKSHOP_STATUSES)[number];

/** Transitions atelier — miroir de app.workshop_guard (SQL). */
export const WORKSHOP_TRANSITIONS: Record<WorkshopStatus, WorkshopStatus[]> = {
  entree: ["diagnostic", "sorti"],
  diagnostic: ["en_reparation", "attente_pieces", "sorti"],
  attente_pieces: ["en_reparation", "sorti"],
  en_reparation: ["attente_pieces", "sorti"],
  sorti: [],
};

/** Coût moyen pondéré des entrées valorisées (null si aucune). */
export function weightedCost(entries: { quantity: number; unit_cost: number | null }[]): number | null {
  const valued = entries.filter((e) => e.unit_cost !== null && e.quantity > 0);
  const q = valued.reduce((a, e) => a + e.quantity, 0);
  return q > 0 ? valued.reduce((a, e) => a + e.quantity * e.unit_cost!, 0) / q : null;
}

const DAY = 86_400_000;
const dayOf = (v: string) => Date.parse(`${v.slice(0, 10)}T00:00:00Z`);

/**
 * Indicateurs atelier : en cours, en attente de pièces, durée moyenne d'immobilisation (jours, entrée → sortie)
 * des passages sortis dans l'année, taux de réparation (réparés / sortis).
 */
export function workshopKpis(jobs: { status: string; received_on: string; released_on: string | null; outcome: string | null }[], year: number) {
  const out = jobs.filter((j) => j.status === "sorti" && j.released_on && j.released_on.slice(0, 4) === String(year));
  const days = out.map((j) => (dayOf(j.released_on!) - dayOf(j.received_on)) / DAY);
  return {
    open: jobs.filter((j) => j.status !== "sorti").length,
    waitingParts: jobs.filter((j) => j.status === "attente_pieces").length,
    released: out.length,
    avgDays: days.length ? days.reduce((a, b) => a + b, 0) / days.length : null,
    repairRate: out.length ? out.filter((j) => j.outcome === "repare").length / out.length : null,
  };
}

// ---------------------------------------------------------------------------
// Documentation technique et indicateurs complémentaires
// ---------------------------------------------------------------------------
export const MODEL_DOC_TYPES = ["notice_utilisation", "manuel_service", "fiche_technique", "protocole_maintenance", "certificat", "schema", "autre"] as const;

/** Clé fabricant|modèle — miroir de app.model_key (sans les accents, casse ignorée). Modèle vide = tous les modèles du fabricant. */
export function modelKey(manufacturer: string | null, model: string | null): string {
  const n = (s: string | null) => (s ?? "").trim().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return `${n(manufacturer)}|${n(model)}`;
}

export interface ExtraKpis {
  failureRate: number | null; preventiveShare: number | null; preventiveCount: number; correctiveCount: number;
  preventiveHours: number; correctiveHours: number;
  backlog: number; costPerEquipment: number | null; costToValue: number | null;
}
/**
 * - taux de panne = pannes / (équipements suivis × années de la période) ;
 * - part du préventif = interventions préventives / (préventives + correctives) terminées ou validées ;
 * - backlog = demandes ouvertes + passages atelier en cours + échéances préventives dépassées ;
 * - coût par équipement = coût de maintenance réalisé / équipements suivis ;
 * - coût / valeur du parc = coût réalisé / Σ valeurs d'acquisition renseignées (null si aucune).
 */
export function computeExtraKpis(i: {
  failures: number; tracked: number; periodHours: number;
  interventions: { types: string[]; hours: number }[];
  openOrders: number; openWorkshop: number; preventiveLate: number;
  totalCost: number; parcValue: number;
}): ExtraKpis {
  const years = i.periodHours / 8760;
  const prev = i.interventions.filter((x) => natureOf(x.types) === "preventif");
  const corr = i.interventions.filter((x) => natureOf(x.types) === "correctif");
  const sum = (xs: { hours: number }[]) => xs.reduce((a, x) => a + x.hours, 0);
  return {
    failureRate: i.tracked > 0 && years > 0 ? i.failures / (i.tracked * years) : null,
    preventiveShare: prev.length + corr.length ? prev.length / (prev.length + corr.length) : null,
    preventiveCount: prev.length, correctiveCount: corr.length, preventiveHours: sum(prev), correctiveHours: sum(corr),
    backlog: i.openOrders + i.openWorkshop + i.preventiveLate,
    costPerEquipment: i.tracked > 0 ? i.totalCost / i.tracked : null,
    costToValue: i.parcValue > 0 ? i.totalCost / i.parcValue : null,
  };
}

/** Répartit des montants sur les équipements concernés (parts égales si plusieurs équipements ; sans équipement : non affecté). */
export function allocateCosts(items: { equipmentIds: string[]; amount: number }[]): { byEquipment: Map<string, number>; unallocated: number } {
  const byEquipment = new Map<string, number>();
  let unallocated = 0;
  for (const it of items) {
    if (!it.equipmentIds.length) { unallocated += it.amount; continue; }
    const share = it.amount / it.equipmentIds.length;
    for (const e of it.equipmentIds) byEquipment.set(e, (byEquipment.get(e) ?? 0) + share);
  }
  return { byEquipment, unallocated };
}
