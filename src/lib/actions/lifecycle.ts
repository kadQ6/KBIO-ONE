"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { LIFECYCLE_STAGES } from "@/lib/domain/lifecycle";
import { mapError, type ActionState } from "./result";

const schema = z.object({
  stage: z.enum(LIFECYCLE_STAGES),
  occurred_on: z.iso.date(),
  note: z.string().trim().max(2000).optional().transform((v) => v || null),
  evidence_intervention_id: z.union([z.uuid(), z.literal("")]).optional().transform((v) => v || null),
});

/** Enregistre une étape du cycle de vie ; toutes les règles (séquence, preuve, habilitation) sont tenues par la base. */
export async function recordLifecycleStepAction(equipmentId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const id = z.uuid().parse(equipmentId);
    const p = schema.safeParse(Object.fromEntries(form.entries()));
    if (!p.success) return { error: "errors.validation" };
    await dbAsCurrentUser((tx, u) => tx`INSERT INTO equipment_lifecycle_events (tenant_id, equipment_id, stage, occurred_on, note, evidence_intervention_id)
      VALUES (${u.tenantId}, ${id}, ${p.data.stage}, ${p.data.occurred_on}, ${p.data.note}, ${p.data.evidence_intervention_id})`);
    revalidatePath(`/biomedical/equipment/${id}`);
    revalidatePath("/biomedical", "layout");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
