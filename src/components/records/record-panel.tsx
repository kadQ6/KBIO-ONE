"use client";
import { useRouter } from "next/navigation";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidePanel } from "@/components/ui/side-panel";
import type { RecordKind } from "@/lib/records/defs";
import { RecordForm, type OptionsMap } from "./record-form";

/** Bouton « Ajouter » + panneau latéral contenant le formulaire générique. */
export function CreateRecordButton({ kind, title, context, options, label, variant = "primary", size = "md", omit, defaultOpen = false, defaults }: {
  kind: RecordKind; title: string; context?: Record<string, string>; options?: OptionsMap; label?: string;
  variant?: "primary" | "outline" | "accent" | "ghost"; size?: "sm" | "md"; omit?: string[]; defaultOpen?: boolean; defaults?: Record<string, string>;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const done = useCallback(() => { setOpen(false); router.refresh(); }, [router]);
  return (
    <>
      <Button variant={variant} size={size} onClick={() => setOpen(true)}><Plus className="h-4 w-4" aria-hidden />{label ?? t("common.add")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={title}>
        <RecordForm kind={kind} context={context} options={options} onDone={done} onCancel={() => setOpen(false)} omit={omit} defaults={defaults} />
      </SidePanel>
    </>
  );
}

/** Ligne cliquable ouvrant l'édition dans un panneau latéral. */
export function EditRecordTrigger({ kind, title, initial, context, options, children, className, extra }: {
  kind: RecordKind; title: string; initial: Record<string, unknown>; context?: Record<string, string>; options?: OptionsMap;
  children: ReactNode; className?: string; extra?: ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const done = useCallback(() => { setOpen(false); router.refresh(); }, [router]);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className ?? "text-left font-medium hover:text-accent hover:underline"}>{children}</button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={title}>
        {extra}
        <RecordForm kind={kind} initial={initial} context={context} options={options} onDone={done} onCancel={() => setOpen(false)} />
      </SidePanel>
    </>
  );
}
