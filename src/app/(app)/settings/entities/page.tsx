import { getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { EntitiesClient, type EntityRow } from "./entities-client";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("entities");

export default async function EntitiesPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  await requirePage("entities.manage");
  const sp = await searchParams;
  const t = await getTranslations("settings.entity");
  const rows = await dbAsCurrentUser((tx) => tx<EntityRow[]>`
    SELECT id, code, name, country, currency, registration_number, tax_id, address, archived_at, version
    FROM legal_entities ORDER BY archived_at NULLS FIRST, code`);
  return (
    <>
      {rows.length === 0 && <div className="mb-4"><EmptyState title={t("empty")} /></div>}
      <EntitiesClient rows={rows.map((r) => ({ ...r, archived_at: r.archived_at ? String(r.archived_at) : null }))} openNew={sp.new === "1"} />
    </>
  );
}
