"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { PAYMENT_METHODS } from "@/lib/domain/finance";
import { CUSTOMS_STATUSES, SHIPPING_MODES } from "@/lib/domain/purchase-dossier";
import { mapError, type ActionState } from "./result";

/**
 * Dossier d'achat (2026-12-18) : une seule page pour tout le parcours d'une commande.
 * Chaque saisie alimente directement la table de référence — Finances (payments) et Parc (equipment) restent à leur place,
 * sans ressaisie. Droits : RLS + capacités (paiement = finance, acheminement/destination = achats, stock/livraison = biomédical).
 */

const uuid = z.uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optDay = day.nullish().or(z.literal("")).transform((v) => v || null);
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const money = z.string().trim().transform((v) => v.replace(/\s/g, "").replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,2})?$/)).refine((v) => Number(v) > 0);
const forbidden = () => Object.assign(new Error("forbidden"), { code: "42501" });

async function run(fn: () => Promise<ActionState | void>): Promise<ActionState> {
  try {
    const r = await fn();
    revalidatePath("/purchases", "layout");
    revalidatePath("/finance", "layout");
    revalidatePath("/biomedical", "layout");
    revalidatePath("/projects", "layout");
    return r ?? { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** 1. Commander — destination (site + emplacement) d'une ligne ; modifiable à tout moment, reprise sur les équipements pas encore livrés. */
export async function setLineDestinationAction(lineId: string, input: { site_id?: string | null; location_id?: string | null }): Promise<ActionState> {
  return run(async () => {
    await requireCapability("purchases.edit");
    const id = uuid.parse(lineId);
    const site = uuid.nullish().or(z.literal("")).transform((v) => v || null).parse(input.site_id);
    const loc = site ? uuid.nullish().or(z.literal("")).transform((v) => v || null).parse(input.location_id) : null;
    await dbAsCurrentUser(async (tx) => {
      if (loc) {
        const [ok] = await tx`SELECT 1 FROM locations WHERE id = ${loc} AND site_id = ${site}`;
        if (!ok) throw Object.assign(new Error("Emplacement hors du site"), { code: "23514" });
      }
      const res = await tx`UPDATE po_lines SET site_id = ${site}, location_id = ${loc} WHERE id = ${id}`;
      if (res.count === 0) throw forbidden();
      // Équipements de la ligne encore au magasin : la destination suit
      await tx`UPDATE equipment SET site_id = ${site}, location_id = ${loc}
        WHERE po_line_id = ${id} AND delivered_on IS NULL AND archived_at IS NULL AND (site_id, location_id) IS DISTINCT FROM (${site}::uuid, ${loc}::uuid)`;
    });
  });
}

const payInput = z.object({
  amount: money, paid_on: day,
  method: z.enum(PAYMENT_METHODS).nullish().or(z.literal("")).transform((v) => v || null),
  reference: optText(200),
});

/** 2. Payer — acompte ou solde : crée le paiement dans Finances (décaissement au fournisseur, devise de la commande), rattaché à la commande. */
export async function recordPoPaymentAction(poId: string, input: z.input<typeof payInput>): Promise<ActionState> {
  return run(async () => {
    await requireCapability("finance.edit");
    const d = payInput.parse(input);
    const id = uuid.parse(poId);
    await dbAsCurrentUser(async (tx, u) => {
      const [po] = await tx`SELECT po.supplier_org_id, po.currency, po.reference, p.legal_entity_id FROM purchase_orders po JOIN projects p ON p.id = po.project_id WHERE po.id = ${id}`;
      if (!po) throw forbidden();
      await tx`INSERT INTO payments ${tx({
        tenant_id: u.tenantId, legal_entity_id: po.legal_entity_id, direction: "decaissement", org_id: po.supplier_org_id,
        paid_on: d.paid_on, currency: po.currency, amount: d.amount, method: d.method, reference: d.reference ?? String(po.reference), po_id: id,
      })}`;
    });
  });
}

const shipInput = z.object({
  shipping_mode: z.enum(SHIPPING_MODES).nullish().or(z.literal("")).transform((v) => v || null),
  forwarder: optText(200), tracking_ref: optText(100),
  shipped_on: optDay, eta: optDay,
  customs_status: z.enum(CUSTOMS_STATUSES).nullish().or(z.literal("")).transform((v) => v || null),
  arrived_on: optDay,
});

/** 3. Acheminer — transport, AWB/BL, date d'arrivée prévue, douane, arrivée. */
export async function savePoShippingAction(poId: string, input: z.input<typeof shipInput>): Promise<ActionState> {
  return run(async () => {
    await requireCapability("purchases.edit");
    const d = shipInput.parse(input);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE purchase_orders SET ${tx(d)} WHERE id = ${uuid.parse(poId)} AND status NOT IN ('demande','annulee')`);
    if (res.count === 0) return { error: "dossier.err.notSent" };
  });
}

const stockInput = z.object({ serial_number: optText(100), storage_location: optText(200) });

/** 5. Stocker — n° de série et emplacement magasin, écrits sur la fiche équipement du parc. */
export async function saveEquipmentStockAction(equipmentId: string, input: z.input<typeof stockInput>): Promise<ActionState> {
  return run(async () => {
    await requireCapability("biomedical.edit");
    const d = stockInput.parse(input);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE equipment SET ${tx(d)} WHERE id = ${uuid.parse(equipmentId)} AND po_line_id IS NOT NULL AND archived_at IS NULL`);
    if (res.count === 0) throw forbidden();
  });
}

const deliverInput = z.object({ delivered_on: day, delivered_to: z.string().trim().min(1).max(200) });

/**
 * 6. Livrer sur site — date et réceptionnaire côté site ; l'équipement prend le site de la ligne de commande
 * et passe à « Affecté » dans son cycle de vie (site requis, contrôlé en base).
 */
export async function deliverEquipmentAction(equipmentId: string, input: z.input<typeof deliverInput>): Promise<ActionState> {
  return run(async () => {
    await requireCapability("biomedical.edit");
    const d = deliverInput.parse(input);
    const id = uuid.parse(equipmentId);
    const r = await dbAsCurrentUser(async (tx, u) => {
      const [e] = await tx`SELECT e.lifecycle_stage, e.delivered_on, coalesce(e.site_id, l.site_id) AS site_id, coalesce(e.location_id, l.location_id) AS location_id
        FROM equipment e JOIN po_lines l ON l.id = e.po_line_id WHERE e.id = ${id} AND e.archived_at IS NULL`;
      if (!e) throw forbidden();
      if (e.delivered_on) return "already";
      if (!e.site_id) return "noSite";
      await tx`UPDATE equipment SET delivered_on = ${d.delivered_on}, delivered_to = ${d.delivered_to}, site_id = ${e.site_id}, location_id = ${e.location_id} WHERE id = ${id}`;
      if (e.lifecycle_stage === "receptionne") {
        await tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on, note, decided_by)
          VALUES (${u.tenantId}, ${id}, 'affecte', ${d.delivered_on}, ${`Livré sur site — réceptionné par ${d.delivered_to}`}, ${u.userId})`;
      }
      return "ok";
    });
    if (r === "already") return { error: "dossier.err.delivered" };
    if (r === "noSite") return { error: "dossier.err.noSite" };
  });
}
