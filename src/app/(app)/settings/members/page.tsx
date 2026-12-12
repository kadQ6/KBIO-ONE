import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { withSystem } from "@/lib/db";
import { MembersClient, type InvitationRow, type MemberRow } from "./members-client";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("members");

export default async function MembersPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  const me = await requirePage("members.manage");
  const sp = await searchParams;
  const { members, invitations } = await dbAsCurrentUser(async (tx) => ({
    members: await tx<MemberRow[]>`
      SELECT m.id, m.role, m.is_active, u.full_name, u.email, u.id AS user_id
      FROM memberships m JOIN users u ON u.id = m.user_id ORDER BY u.full_name`,
    invitations: await tx<InvitationRow[]>`
      SELECT id, email, role, expires_at::text FROM invitations
      WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`,
  }));
  // Statut de double authentification : table réservée au chemin système, seul l'état actif/inactif est exposé
  const ids = members.map((m) => m.user_id);
  const mfa = new Set(ids.length ? (await withSystem((tx) => tx`SELECT user_id FROM user_mfa WHERE enabled_at IS NOT NULL AND user_id = ANY(${ids})`, "auth")).map((r) => String(r.user_id)) : []);
  return <MembersClient members={members.map((m) => ({ ...m, mfa: mfa.has(m.user_id) }))} invitations={invitations} meId={me.userId} openInvite={sp.invite === "1"} />;
}
