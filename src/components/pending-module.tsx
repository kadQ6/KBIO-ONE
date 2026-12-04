import { getTranslations } from "next-intl/server";
import { Construction } from "lucide-react";
import { PageHeader } from "@/components/ui/feedback";

/** Écran explicite pour un module non encore livré : aucune donnée fictive affichée. */
export async function PendingModule({ moduleKey, lot }: { moduleKey: string; lot: number }) {
  const t = await getTranslations();
  const name = t(`nav.${moduleKey}`);
  return (
    <>
      <PageHeader title={name} />
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border p-10 text-center">
        <Construction className="h-8 w-8 text-muted" aria-hidden />
        <p className="font-medium">{t("pending.title", { module: name })}</p>
        <p className="max-w-lg text-sm text-muted">{t("pending.body", { lot })}</p>
      </div>
    </>
  );
}
