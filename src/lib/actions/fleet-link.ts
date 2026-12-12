"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { mapError, type ActionState } from "./result";

/**
 * Interconnexion achats → parc (2026-12-12) : les unités reçues d'une ligne de commande entrent au parc sans ressaisie.
 * Désignation, référence, projet et valeur d'acquisition (PU × taux de la commande, devise du projet) repris de la ligne ;
 * équipement « en stock », cycle de vie Commandé → Réceptionné (date de la dernière réception). Une unité reçue = un équipement.
 */
export async function addReceivedToFleetAction(poLineId: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const id = z.uuid().parse(poLineId);
    const n = await dbAsCurrentUser(async (tx, u) => {
      const [l] = await tx`SELECT l.id, l.designation, l.reference, l.received_qty, round(l.unit_price * po.fx_rate, 2)::text AS value,
          po.project_id, po.ordered_on::text AS ordered_on, po.reference AS po_ref,
          (SELECT max(r.received_on)::text FROM receipts r WHERE r.po_line_id = l.id) AS received_on,
          (SELECT count(*)::int FROM equipment e WHERE e.po_line_id = l.id AND e.archived_at IS NULL) AS in_fleet
        FROM po_lines l JOIN purchase_orders po ON po.id = l.po_id WHERE l.id = ${id}`;
      if (!l) throw Object.assign(new Error("line"), { code: "FLEET_LINE" });
      const todo = Math.min(50, Math.floor(Number(l.received_qty)) - Number(l.in_fleet));
      if (todo <= 0) throw Object.assign(new Error("none"), { code: "FLEET_NONE" });
      const day = (l.received_on as string | null) ?? new Date().toISOString().slice(0, 10);
      for (let i = 0; i < todo; i++) {
        const [e] = await tx`INSERT INTO equipment (tenant_id, designation, model, project_id, acquisition_value, status, po_line_id, notes)
          VALUES (${u.tenantId}, ${String(l.designation).slice(0, 300)}, ${(l.reference as string | null)?.slice(0, 200) ?? null}, ${l.project_id}, ${l.value},
            'en_stock', ${id}, ${`Commande ${String(l.po_ref)}`}) RETURNING id`;
        if (l.ordered_on) await tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on, decided_by)
          VALUES (${u.tenantId}, ${e!.id}, 'commande', ${l.ordered_on}, ${u.userId})`;
        await tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on, decided_by)
          VALUES (${u.tenantId}, ${e!.id}, 'receptionne', ${day}, ${u.userId})`;
      }
      return todo;
    });
    revalidatePath("/purchases", "layout");
    revalidatePath("/biomedical", "layout");
    return { ok: true, data: { count: String(n) } };
  } catch (e) {
    return mapError(e);
  }
}
