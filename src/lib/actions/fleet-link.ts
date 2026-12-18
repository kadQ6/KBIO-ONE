"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { acquisitionFromOrder } from "@/lib/domain/money";
import { mapError, type ActionState } from "./result";

/**
 * Interconnexion achats → parc (2026-12-12) : les unités reçues d'une ligne de commande entrent au parc sans ressaisie.
 * Désignation, référence et projet repris de la ligne ; équipement « en stock », cycle de vie Commandé → Réceptionné.
 * Audit 2026-12 : chaque unité est rattachée à SA réception (date réelle, plafond par réception, migration 0051) ;
 * valeur d'acquisition = PU HT × taux figé de la commande, en devise du projet, base « commande HT » (hors frais d'approche).
 */
export async function addReceivedToFleetAction(poLineId: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const id = z.uuid().parse(poLineId);
    const n = await dbAsCurrentUser(async (tx, u) => {
      const [l] = await tx`SELECT l.id, l.designation, l.reference, l.site_id, l.location_id, l.unit_price::text AS unit_price, po.fx_rate::text AS fx_rate,
          po.project_id, p.currency AS project_currency, po.ordered_on::text AS ordered_on, po.reference AS po_ref
        FROM po_lines l JOIN purchase_orders po ON po.id = l.po_id JOIN projects p ON p.id = po.project_id WHERE l.id = ${id}`;
      if (!l) throw Object.assign(new Error("line"), { code: "FLEET_LINE" });
      // Audit 2026-12 : arrondi selon les règles monétaires centralisées (0 décimale en DJF, XOF…), jamais 2 décimales en dur
      const value = acquisitionFromOrder(l.unit_price as string, l.fx_rate as string | null, String(l.project_currency));
      // Audit 2026-12 : un équipement archivé garde sa place sur la réception (l'archivage ne libère aucune unité reçue)
      // Places libres par réception, dans l'ordre chronologique
      const receipts = await tx`SELECT r.id, r.received_on::text AS received_on,
          floor(r.quantity)::int - (SELECT count(*)::int FROM equipment e WHERE e.receipt_id = r.id) AS free
        FROM receipts r WHERE r.po_line_id = ${id} ORDER BY r.received_on, r.created_at, r.id`;
      let budget = 50, created = 0;
      for (const r of receipts) {
        for (let i = 0; i < Number(r.free) && budget > 0; i++, budget--) {
          const [e] = await tx`INSERT INTO equipment (tenant_id, designation, model, project_id, acquisition_value, acquisition_currency, acquisition_basis,
              status, po_line_id, receipt_id, notes, site_id, location_id)
            VALUES (${u.tenantId}, ${String(l.designation).slice(0, 300)}, ${(l.reference as string | null)?.slice(0, 200) ?? null}, ${l.project_id}, ${value},
              ${l.project_currency}, 'commande_ht', 'en_stock', ${id}, ${r.id}, ${`Commande ${String(l.po_ref)} — réception du ${String(r.received_on)}`},
              ${(l.site_id as string | null) ?? null}, ${(l.location_id as string | null) ?? null}) RETURNING id`;
          if (l.ordered_on) await tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on, decided_by)
            VALUES (${u.tenantId}, ${e!.id}, 'commande', ${l.ordered_on}, ${u.userId})`;
          await tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on, decided_by)
            VALUES (${u.tenantId}, ${e!.id}, 'receptionne', ${r.received_on}, ${u.userId})`;
          created++;
        }
      }
      if (created === 0) throw Object.assign(new Error("none"), { code: "FLEET_NONE" });
      return created;
    });
    revalidatePath("/purchases", "layout");
    revalidatePath("/biomedical", "layout");
    return { ok: true, data: { count: String(n) } };
  } catch (e) {
    return mapError(e);
  }
}
