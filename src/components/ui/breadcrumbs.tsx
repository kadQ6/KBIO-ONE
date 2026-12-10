import Link from "next/link";
import { getTranslations } from "next-intl/server";

/**
 * Fil d'Ariane commun à toutes les fiches (2026-12-10) : rubrique › sous-rubrique › fiche courante.
 * Le dernier élément, sans lien, porte aria-current="page".
 */
export async function Breadcrumbs({ items }: { items: { label: string; href?: string; mono?: boolean }[] }) {
  const t = await getTranslations("common");
  return (
    <nav aria-label={t("breadcrumb")} className="mb-1 text-xs text-muted">
      <ol className="flex flex-wrap items-center gap-x-1">
        {items.map((it, i) => (
          <li key={`${i}-${it.label}`} className="inline-flex min-w-0 items-center gap-x-1">
            {i > 0 && <span aria-hidden>/</span>}
            {it.href
              ? <Link href={it.href} className={`hover:underline ${it.mono ? "font-mono" : ""}`}>{it.label}</Link>
              : <span aria-current="page" className={`truncate ${it.mono ? "font-mono" : ""}`}>{it.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
