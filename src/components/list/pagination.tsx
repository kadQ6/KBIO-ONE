import Link from "next/link";
import { getTranslations } from "next-intl/server";

export const PAGE_SIZE = 25;

export function pageParam(v: string | undefined): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 10_000 ? n : 1;
}

/** Pagination serveur (on charge PAGE_SIZE + 1 lignes pour savoir s'il y a une suite). */
export async function Pagination({ page, hasMore, params, basePath }: { page: number; hasMore: boolean; params: Record<string, string | undefined>; basePath: string }) {
  if (page === 1 && !hasMore) return null;
  const t = await getTranslations("common");
  const href = (p: number) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
    sp.set("page", String(p));
    return `${basePath}?${sp.toString()}`;
  };
  return (
    <nav className="mt-3 flex items-center justify-end gap-3 text-sm" aria-label={t("pagination")}>
      {page > 1 && <Link href={href(page - 1)} className="text-accent hover:underline">← {t("previous")}</Link>}
      <span className="text-muted">{t("page", { page })}</span>
      {hasMore && <Link href={href(page + 1)} className="text-accent hover:underline">{t("next")} →</Link>}
    </nav>
  );
}
