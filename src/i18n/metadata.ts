import { getTranslations } from "next-intl/server";

/** Titre d'onglet du navigateur traduit (clé `meta.*`), à exporter comme `generateMetadata` d'une page. */
export function titled(key: string) {
  return async function generateMetadata() {
    const t = await getTranslations("meta");
    return { title: t(key) };
  };
}
