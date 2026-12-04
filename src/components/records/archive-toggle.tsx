"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { setArchivedAction } from "@/lib/actions/records";
import type { RecordKind } from "@/lib/records/defs";

export function ArchiveToggle({ kind, id, archived }: { kind: RecordKind; id: string; archived: boolean }) {
  const t = useTranslations("common");
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button size="sm" variant="ghost" disabled={pending}
      onClick={() => start(async () => { await setArchivedAction(kind, id, !archived); router.refresh(); })}>
      {archived ? t("restore") : t("archive")}
    </Button>
  );
}
