import { startTransition, type FormEvent } from "react";

/**
 * Soumission d'un formulaire vers une action `useActionState` sans la réinitialisation automatique de React 19 :
 * en cas d'erreur, les saisies (et le choix des listes) sont conservées. Le bouton cliqué est transmis.
 */
export function submitKeepingValues(action: (fd: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(fd));
  };
}
