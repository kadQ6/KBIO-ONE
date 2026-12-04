"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { generateToken, hashToken } from "@/lib/auth/crypto";
import { ROLES } from "@/lib/auth/permissions";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { LegalEntitySchema } from "@/lib/validation/entities";
import { formToObject, mapError, zodFieldErrors, type ActionState } from "./result";

export async function saveLegalEntityAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("entities.manage");
    const raw = formToObject(form);
    const parsed = LegalEntitySchema.safeParse(raw);
    if (!parsed.success) return { error: "errors.validation", fieldErrors: zodFieldErrors(parsed.error) };
    const d = parsed.data;
    const id = raw.id;
    const version = Number(raw.version ?? 0);
    await dbAsCurrentUser(async (tx, u) => {
      if (id) {
        const res = await tx`
          UPDATE legal_entities SET code = ${d.code}, name = ${d.name}, country = ${d.country}, currency = ${d.currency},
            registration_number = ${d.registration_number}, tax_id = ${d.tax_id}, address = ${d.address}
          WHERE id = ${id} AND version = ${version}`;
        if (res.count === 0) throw new Error("VERSION_CONFLICT");
      } else {
        await tx`
          INSERT INTO legal_entities (tenant_id, code, name, country, currency, registration_number, tax_id, address)
          VALUES (${u.tenantId}, ${d.code}, ${d.name}, ${d.country}, ${d.currency}, ${d.registration_number}, ${d.tax_id}, ${d.address})`;
      }
    });
    revalidatePath("/settings/entities");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

export async function setLegalEntityArchivedAction(id: string, archived: boolean): Promise<ActionState> {
  try {
    await requireCapability("entities.manage");
    await dbAsCurrentUser((tx) => tx`UPDATE legal_entities SET archived_at = ${archived ? new Date() : null} WHERE id = ${id}`);
    revalidatePath("/settings/entities");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

const InviteSchema = z.object({ email: z.email().max(320), role: z.enum(ROLES) });

export async function inviteMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("members.manage");
    const parsed = InviteSchema.safeParse(formToObject(form));
    if (!parsed.success) return { error: "errors.validation", fieldErrors: zodFieldErrors(parsed.error) };
    const token = generateToken();
    await dbAsCurrentUser((tx, u) => tx`
      INSERT INTO invitations (tenant_id, email, role, token_hash, expires_at, created_by)
      VALUES (${u.tenantId}, ${parsed.data.email.toLowerCase()}, ${parsed.data.role}, ${hashToken(token)}, now() + interval '7 days', ${u.userId})`);
    revalidatePath("/settings/members");
    const base = process.env.APP_URL ?? "http://localhost:3000";
    return { ok: true, data: { link: `${base}/invite/${token}` } };
  } catch (e) {
    return mapError(e);
  }
}

export async function revokeInvitationAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("members.manage");
    await dbAsCurrentUser((tx) => tx`UPDATE invitations SET revoked_at = now() WHERE id = ${id} AND accepted_at IS NULL`);
    revalidatePath("/settings/members");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

const MemberUpdateSchema = z.object({ membershipId: z.uuid(), role: z.enum(ROLES).optional(), isActive: z.boolean().optional() });

export async function updateMemberAction(input: z.input<typeof MemberUpdateSchema>): Promise<ActionState> {
  try {
    const me = await requireCapability("members.manage");
    const p = MemberUpdateSchema.parse(input);
    await dbAsCurrentUser(async (tx) => {
      const [m] = await tx`SELECT user_id FROM memberships WHERE id = ${p.membershipId}`;
      if (!m) throw Object.assign(new Error("not found"), { code: "42501" });
      if (m.user_id === me.userId) throw Object.assign(new Error("self"), { code: "23514" });
      if (p.role) await tx`UPDATE memberships SET role = ${p.role} WHERE id = ${p.membershipId}`;
      if (p.isActive !== undefined) await tx`UPDATE memberships SET is_active = ${p.isActive} WHERE id = ${p.membershipId}`;
    });
    revalidatePath("/settings/members");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
