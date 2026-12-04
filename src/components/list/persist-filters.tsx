"use client";
import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * Filtres persistants : mémorise la requête de la liste et la restaure si l'on revient
 * sur la page sans paramètres. `?reset=1` efface la mémoire.
 */
export function PersistFilters({ storageKey }: { storageKey: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    const key = `kbio.filters.${storageKey}`;
    try {
      if (params.get("reset") === "1") { localStorage.removeItem(key); return; }
      const relevant = new URLSearchParams(params);
      relevant.delete("page");
      relevant.delete("tab");
      if ([...relevant.keys()].length > 0) {
        localStorage.setItem(key, params.toString());
      } else {
        const saved = localStorage.getItem(key);
        if (saved) {
          const merged = new URLSearchParams(saved);
          const tab = params.get("tab");
          if (tab) merged.set("tab", tab);
          router.replace(`${pathname}?${merged.toString()}`);
        }
      }
    } catch { /* stockage indisponible */ }
  }, [params, router, pathname, storageKey]);
  return null;
}
