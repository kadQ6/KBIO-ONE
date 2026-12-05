"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { monthsBetween } from "@/lib/domain/hr";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();
const month = z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/).transform((v) => `${v.slice(0, 7)}-01`);
const refresh = () => {
  revalidatePath("/resources", "layout");
  revalidatePath("/projects", "layout");
  revalidatePath("/finance", "layout");
};

const allocationInput = z.object({
  person_id: uuid, project_id: uuid, from: month, to: month,
  percent: z.string().trim().transform((v) => v.replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,2})?$/)).refine((v) => Number(v) > 0 && Number(v) <= 100),
  note: z.string().trim().max(500).nullish().transform((v) => v || null),
});

/**
 * Affecte une personne à un projet sur une période (un enregistrement par mois, % remplacé si déjà présent).
 * Le total ≤ 100 % par mois et la période d'emploi sont contrôlés en base ; tout ou rien.
 */
export async function allocateAction(input: z.input<typeof allocationInput>): Promise<ActionState> {
  try {
    await requireCapability("hr.view");
    const d = allocationInput.parse(input);
    const months = monthsBetween(d.from, d.to);
    if (months.length === 0) return { error: "hr.err.period" };
    await dbAsCurrentUser(async (tx, u) => {
      for (const m of months) {
        await tx`INSERT INTO hr_allocations (tenant_id, person_id, project_id, month, percent, note)
          VALUES (${u.tenantId}, ${d.person_id}, ${d.project_id}, ${m}, ${d.percent}, ${d.note})
          ON CONFLICT (person_id, project_id, month) DO UPDATE SET percent = EXCLUDED.percent, note = coalesce(EXCLUDED.note, hr_allocations.note)`;
      }
    });
    refresh();
    return { ok: true, data: { months: String(months.length) } };
  } catch (e) {
    return mapError(e);
  }
}

/** Supprime une affectation mensuelle ou un coût mensuel (RLS : périmètre et rôle). */
export async function deleteHrRowAction(kind: "allocation" | "costRate", id: string): Promise<ActionState> {
  try {
    await requireCapability(kind === "costRate" ? "hr.costs" : "hr.view");
    const res = await dbAsCurrentUser((tx) => kind === "costRate"
      ? tx`DELETE FROM hr_cost_rates WHERE id = ${uuid.parse(id)}`
      : tx`DELETE FROM hr_allocations WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
