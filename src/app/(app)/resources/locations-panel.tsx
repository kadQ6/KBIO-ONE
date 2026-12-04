"use client";
import { useTranslations } from "next-intl";
import { CreateRecordButton } from "@/components/records/record-panel";

/** Hiérarchie bâtiment/service/salle d'un site (lecture + ajout). */
export function LocationsPanel({ siteId, locations }: { siteId: string; locations: Record<string, unknown>[] }) {
  const t = useTranslations();
  return (
    <section className="mb-6 rounded-md border border-border p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold">{t("resources.locations")}</h3>
        <CreateRecordButton kind="location" title={t("resources.newLocation")} context={{ site_id: siteId }} size="sm" variant="outline" />
      </div>
      {locations.length === 0 ? <p className="text-sm text-muted">{t("common.noData")}</p> : (
        <ul className="space-y-1 text-sm">
          {locations.map((l) => <li key={String(l.id)}>{t(`enums.locationKind.${l.kind}`)} · {String(l.name)}{l.code ? ` (${l.code})` : ""}</li>)}
        </ul>
      )}
    </section>
  );
}
