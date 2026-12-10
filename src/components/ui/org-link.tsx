import Link from "next/link";

/** Nom d'organisation cliquable vers sa fiche 360° (texte simple si l'identifiant manque). */
export function OrgLink({ id, name, className }: { id: unknown; name: unknown; className?: string }) {
  if (!name) return null;
  if (!id) return <>{String(name)}</>;
  return <Link href={`/resources/organizations/${String(id)}`} className={className ?? "hover:underline"}>{String(name)}</Link>;
}
