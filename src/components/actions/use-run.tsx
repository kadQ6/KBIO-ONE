"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Alert } from "@/components/ui/feedback";
import type { ActionState } from "@/lib/actions/result";

/**
 * Exécution d'une server action depuis un composant client (factorisé le 2026-12-10) :
 * état « en cours », dernier résultat (erreur traduite par ActionError), rafraîchissement de la page en cas de succès.
 */
export function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<ActionState>();
  const run = (fn: () => Promise<ActionState>, after?: (r: ActionState) => void) => start(async () => {
    const r = await fn();
    setState(r);
    if (r?.ok) { after?.(r); router.refresh(); }
  });
  return { pending, state, run, setState };
}

/** Message d'erreur d'une action (clé i18n), annoncé aux lecteurs d'écran ; `block` = encadré pleine largeur. */
export function ActionError({ state, block = false }: { state: ActionState; block?: boolean }) {
  const t = useTranslations();
  if (!state?.error) return null;
  return block ? <Alert tone="danger">{t(state.error)}</Alert> : <span className="text-xs text-danger" role="alert">{t(state.error)}</span>;
}

/** Bouton « × » de suppression d'une ligne : confirmation, action, erreur affichée à côté (refus de droit compris). */
export function DeleteButton({ action, errorFirst = false }: { action: () => Promise<ActionState>; errorFirst?: boolean }) {
  const t = useTranslations("common");
  const { pending, state, run } = useRun();
  const err = <ActionError state={state} />;
  return (
    <span className="inline-flex items-center gap-1">
      {errorFirst && err}
      <button type="button" disabled={pending} aria-label={t("delete")} title={t("delete")}
        onClick={() => { if (confirm(t("confirmDelete"))) run(action); }}
        className="rounded px-1.5 text-muted hover:bg-danger/10 hover:text-danger">×</button>
      {!errorFirst && err}
    </span>
  );
}
