import { D } from "@/lib/domain/money";

/** Dossier d'achat (2026-12-18) : les 7 étapes d'une commande, calculées sur les données réelles (aucun statut saisi à la main). */
export const SHIPPING_MODES = ["aerien", "maritime", "routier", "coursier", "enlevement"] as const;
export const CUSTOMS_STATUSES = ["sans_objet", "en_douane", "dedouane"] as const;
export const DOSSIER_STEPS = ["commander", "payer", "acheminer", "receptionner", "stocker", "livrer", "parc"] as const;
export type DossierStepKey = (typeof DOSSIER_STEPS)[number];
export type StepState = "done" | "partial" | "todo" | "hidden";

/** Cycle de vie : étapes à partir desquelles l'équipement est remis au parc (installé et au-delà). */
const IN_SERVICE = ["installe", "mis_en_service", "forme", "autorise", "en_maintenance"];
const SENT = ["envoyee", "recue_partielle", "recue"];

export type DossierInput = {
  status: string;
  totalTtc: string;
  /** Total payé sur la commande (devise de la commande) ; null = non visible (profil sans droits finances). */
  paid: string | null;
  shippedOn: string | null;
  trackingRef: string | null;
  arrivedOn: string | null;
  /** Unités reçues (somme des parties entières des quantités reçues). */
  receivedUnits: number;
  fleet: { storageLocation: string | null; deliveredOn: string | null; stage: string | null; archived?: boolean }[];
};

export type DossierStep = { key: DossierStepKey; state: StepState };

export function dossierSteps(i: DossierInput): { steps: DossierStep[]; current: DossierStepKey | null } {
  const fleet = i.fleet.filter((e) => !e.archived);
  const allIn = i.receivedUnits > 0 && fleet.length >= i.receivedUnits;
  const total = D(i.totalTtc || "0");
  const received = i.status === "recue";
  const steps: DossierStep[] = [
    { key: "commander", state: SENT.includes(i.status) ? "done" : "todo" },
    { key: "payer", state: i.paid === null ? "hidden"
      : total.gt(0) && D(i.paid).gte(total.mul(0.99)) ? "done" : D(i.paid).gt(0) ? "partial" : "todo" },
    { key: "acheminer", state: i.arrivedOn || i.status === "recue_partielle" || received ? "done" : i.shippedOn || i.trackingRef ? "partial" : "todo" },
    { key: "receptionner", state: received ? "done" : i.status === "recue_partielle" ? "partial" : "todo" },
    { key: "stocker", state: allIn && fleet.every((e) => e.storageLocation || e.deliveredOn) ? "done"
      : fleet.some((e) => e.storageLocation || e.deliveredOn) ? "partial" : "todo" },
    { key: "livrer", state: allIn && fleet.every((e) => e.deliveredOn) ? (received ? "done" : "partial") : fleet.some((e) => e.deliveredOn) ? "partial" : "todo" },
    { key: "parc", state: allIn && received && fleet.every((e) => e.stage && IN_SERVICE.includes(e.stage)) ? "done"
      : fleet.some((e) => e.stage && IN_SERVICE.includes(e.stage)) ? "partial" : "todo" },
  ];
  if (i.status === "annulee") return { steps, current: null };
  const current = steps.find((s) => s.state === "todo" || s.state === "partial")?.key ?? null;
  return { steps, current };
}
