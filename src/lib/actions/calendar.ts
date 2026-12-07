"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { disconnectCalendar, loadAgenda, renameCalendar, saveCalendarConnection } from "@/lib/connectors/calendar-service";
import { secretKey } from "@/lib/crypto";
import { mapError, type ActionState } from "./result";

const refresh = () => { revalidatePath("/today"); revalidatePath("/today/agenda"); };

export async function saveCalendarAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const u = await requireUser();
    if (!secretKey()) return { error: "agenda.err.noKey" };
    const ctx = { userId: u.userId, tenantId: u.tenantId };
    const url = String(form.get("url") ?? "");
    const label = String(form.get("label") ?? "");
    if (!url.trim()) {
      // Adresse non ressaisie : on garde celle qui est enregistrée et on met seulement le nom à jour
      const a = await renameCalendar(ctx, label);
      refresh();
      if (a.state === "none") return { error: "agenda.err.invalid", fieldErrors: { url: "required" } };
      return a.state === "error" ? { error: `agenda.err.${a.kind}` } : { ok: true, data: { events: String(a.events.length) } };
    }
    const r = await saveCalendarConnection(ctx, url, label);
    refresh();
    return r.ok ? { ok: true, data: { events: String(r.events) } } : { error: `agenda.err.${r.kind}` };
  } catch (e) { return mapError(e); }
}

export async function refreshCalendarAction(): Promise<ActionState> {
  try {
    const u = await requireUser();
    const r = await loadAgenda({ userId: u.userId, tenantId: u.tenantId }, true);
    refresh();
    return r.state === "error" ? { error: `agenda.err.${r.kind}` } : { ok: true };
  } catch (e) { return mapError(e); }
}

export async function disconnectCalendarAction(): Promise<ActionState> {
  try {
    const u = await requireUser();
    await disconnectCalendar({ userId: u.userId, tenantId: u.tenantId });
    refresh();
    return { ok: true };
  } catch (e) { return mapError(e); }
}
