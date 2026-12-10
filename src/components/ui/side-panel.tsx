"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";

/** Panneau latéral accessible (dialog natif : focus piégé, Échap pour fermer). */
export function SidePanel({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const t = useTranslations("common");
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="side-panel-title"
      className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-lg bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/40"
    >
      {open && <div className="flex h-full flex-col">
        <header className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 id="side-panel-title" className="font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="rounded p-1 hover:bg-surface-2" aria-label={t("close")}>
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>}
    </dialog>
  );
}
