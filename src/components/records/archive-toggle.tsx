"use client";

import { useTranslations } from "next-intl";
import { ActionError, useRun } from "@/components/actions/use-run";
import { Button } from "@/components/ui/button";
import { setArchivedAction } from "@/lib/actions/records";
import type { ActionState } from "@/lib/actions/result";
import type { RecordKind } from "@/lib/records/defs";

/** Archiver / restaurer : le résultat de l'action est affiché (un refus de droit n'est plus muet). */
export function ArchiveButton({ archived, action }: { archived: boolean; action: () => Promise<ActionState> }) {
  const t = useTranslations("common");
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <ActionError state={state} />
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(action)}>
        {archived ? t("restore") : t("archive")}
      </Button>
    </span>
  );
}

export function ArchiveToggle({ kind, id, archived }: { kind: RecordKind; id: string; archived: boolean }) {
  return <ArchiveButton archived={archived} action={() => setArchivedAction(kind, id, !archived)} />;
}
