"use client";
import { ActionError, useRun } from "@/components/actions/use-run";
import { Button } from "@/components/ui/button";
import { addReceivedToFleetAction } from "@/lib/actions/fleet-link";

export function AddToFleetButton({ lineId, label }: { lineId: string; label: string }) {
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} aria-label={label} onClick={() => run(() => addReceivedToFleetAction(lineId))}>{label.split(" — ")[0]}</Button>
      <ActionError state={state} />
    </span>
  );
}
