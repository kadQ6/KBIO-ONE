"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { ActionError, useRun } from "@/components/actions/use-run";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { deliverEquipmentAction, recordPoPaymentAction, saveEquipmentStockAction, savePoShippingAction, setLineDestinationAction } from "@/lib/actions/purchase-dossier";
import { PAYMENT_METHODS } from "@/lib/domain/finance";
import { CUSTOMS_STATUSES, SHIPPING_MODES } from "@/lib/domain/purchase-dossier";

type Opt = { value: string; label: string };
const lbl = "block space-y-1 text-xs";
const cap = "font-medium text-muted";

/** 1. Destination d'une ligne : site (+ emplacement du site). Enregistrée au changement. */
export function DestinationSelect({ lineId, siteId, locationId, groups, locations, disabled }: {
  lineId: string; siteId: string | null; locationId: string | null; groups: { label: string; options: Opt[] }[]; locations: (Opt & { site: string })[]; disabled?: boolean;
}) {
  const t = useTranslations("dossier");
  const { pending, state, run } = useRun();
  const [site, setSite] = useState(siteId ?? "");
  const [loc, setLoc] = useState(locationId ?? "");
  const locs = locations.filter((l) => l.site === site);
  const save = (s: string, l: string) => run(() => setLineDestinationAction(lineId, { site_id: s, location_id: l }));
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Select aria-label={t("destination.site")} className="h-8 w-64 text-xs" disabled={disabled || pending} value={site}
        onChange={(e) => { setSite(e.target.value); setLoc(""); save(e.target.value, ""); }}>
        <option value="">{t("destination.none")}</option>
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>{g.options.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</optgroup>
        ))}
      </Select>
      {site && locs.length > 0 && (
        <Select aria-label={t("destination.location")} className="h-8 w-40 text-xs" disabled={disabled || pending} value={loc}
          onChange={(e) => { setLoc(e.target.value); save(site, e.target.value); }}>
          <option value="">{t("destination.anyLocation")}</option>{locs.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
        </Select>
      )}
      <ActionError state={state} />
    </span>
  );
}

/** 2. Paiement (acompte ou solde) : écrit le paiement dans Finances, rattaché à la commande. */
export function PaymentForm({ poId, currency, today, suggested }: { poId: string; currency: string; today: string; suggested: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const [f, setF] = useState({ amount: suggested, paid_on: today, method: "virement", reference: "" });
  return (
    <form className="grid gap-2 sm:grid-cols-5 sm:items-end" onSubmit={(e) => {
      e.preventDefault();
      run(() => recordPoPaymentAction(poId, { ...f, method: f.method as (typeof PAYMENT_METHODS)[number] }), () => setF({ ...f, amount: "", reference: "" }));
    }}>
      <label className={lbl}><span className={cap}>{t("dossier.pay.amount", { currency })} *</span>
        <Input required inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
      <label className={lbl}><span className={cap}>{t("fields.paid_on")} *</span>
        <Input type="date" required value={f.paid_on} max={today} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></label>
      <label className={lbl}><span className={cap}>{t("fields.method")}</span>
        <Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
          {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{t(`enums.paymentMethod.${m}`)}</option>)}
        </Select></label>
      <label className={lbl}><span className={cap}>{t("dossier.pay.reference")}</span>
        <Input value={f.reference} maxLength={200} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
      <span className="flex items-center gap-2"><Button type="submit" size="sm" disabled={pending}>{t("dossier.pay.save")}</Button><ActionError state={state} /></span>
    </form>
  );
}

type Ship = { shipping_mode: string; forwarder: string; tracking_ref: string; shipped_on: string; eta: string; customs_status: string; arrived_on: string };

/** 3. Acheminement : transport, AWB/BL, ETA, douane, arrivée. */
export function ShippingForm({ poId, initial, today, disabled }: { poId: string; initial: Ship; today: string; disabled?: boolean }) {
  const t = useTranslations("dossier");
  const { pending, state, run } = useRun();
  const [f, setF] = useState(initial);
  const set = (k: keyof Ship) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="grid gap-2 sm:grid-cols-4 sm:items-end" onSubmit={(e) => {
      e.preventDefault();
      run(() => savePoShippingAction(poId, { ...f, shipping_mode: f.shipping_mode as (typeof SHIPPING_MODES)[number] | "", customs_status: f.customs_status as (typeof CUSTOMS_STATUSES)[number] | "" }));
    }}>
      <label className={lbl}><span className={cap}>{t("ship.mode")}</span>
        <Select value={f.shipping_mode} disabled={disabled} onChange={set("shipping_mode")}>
          <option value="">—</option>{SHIPPING_MODES.map((m) => <option key={m} value={m}>{t(`ship.modes.${m}`)}</option>)}
        </Select></label>
      <label className={lbl}><span className={cap}>{t("ship.forwarder")}</span><Input value={f.forwarder} maxLength={200} disabled={disabled} onChange={set("forwarder")} /></label>
      <label className={lbl}><span className={cap}>{t("ship.tracking")}</span><Input value={f.tracking_ref} maxLength={100} disabled={disabled} onChange={set("tracking_ref")} /></label>
      <label className={lbl}><span className={cap}>{t("ship.customs")}</span>
        <Select value={f.customs_status} disabled={disabled} onChange={set("customs_status")}>
          <option value="">—</option>{CUSTOMS_STATUSES.map((m) => <option key={m} value={m}>{t(`ship.customsStatus.${m}`)}</option>)}
        </Select></label>
      <label className={lbl}><span className={cap}>{t("ship.shippedOn")}</span><Input type="date" value={f.shipped_on} max={today} disabled={disabled} onChange={set("shipped_on")} /></label>
      <label className={lbl}><span className={cap}>{t("ship.eta")}</span><Input type="date" value={f.eta} disabled={disabled} onChange={set("eta")} /></label>
      <label className={lbl}><span className={cap}>{t("ship.arrivedOn")}</span><Input type="date" value={f.arrived_on} max={today} disabled={disabled} onChange={set("arrived_on")} /></label>
      <span className="flex items-center gap-2"><Button type="submit" size="sm" disabled={pending || disabled}>{t("save")}</Button><ActionError state={state} /></span>
    </form>
  );
}

/** 5. Stock : n° de série et emplacement magasin d'un équipement. */
export function StockForm({ equipmentId, serial, location, disabled }: { equipmentId: string; serial: string; location: string; disabled?: boolean }) {
  const t = useTranslations("dossier");
  const { pending, state, run } = useRun();
  const [f, setF] = useState({ serial_number: serial, storage_location: location });
  return (
    <form className="flex flex-wrap items-center gap-1" onSubmit={(e) => { e.preventDefault(); run(() => saveEquipmentStockAction(equipmentId, f)); }}>
      <Input aria-label={t("stock.serial")} placeholder={t("stock.serial")} className="h-8 w-36 text-xs" maxLength={100} disabled={disabled}
        value={f.serial_number} onChange={(e) => setF({ ...f, serial_number: e.target.value })} />
      <Input aria-label={t("stock.location")} placeholder={t("stock.location")} className="h-8 w-40 text-xs" maxLength={200} disabled={disabled}
        value={f.storage_location} onChange={(e) => setF({ ...f, storage_location: e.target.value })} />
      <Button type="submit" size="sm" variant="outline" disabled={pending || disabled}>{t("save")}</Button>
      <ActionError state={state} />
    </form>
  );
}

/** 6. Livraison sur site : date + réceptionnaire ; l'équipement passe à « Affecté ». */
export function DeliverForm({ equipmentId, today, disabled }: { equipmentId: string; today: string; disabled?: boolean }) {
  const t = useTranslations("dossier");
  const { pending, state, run } = useRun();
  const [f, setF] = useState({ delivered_on: today, delivered_to: "" });
  return (
    <form className="flex flex-wrap items-center gap-1" onSubmit={(e) => { e.preventDefault(); run(() => deliverEquipmentAction(equipmentId, f)); }}>
      <Input type="date" aria-label={t("deliver.date")} className="h-8 w-36 text-xs" required max={today} disabled={disabled}
        value={f.delivered_on} onChange={(e) => setF({ ...f, delivered_on: e.target.value })} />
      <Input aria-label={t("deliver.to")} placeholder={t("deliver.to")} className="h-8 w-44 text-xs" required maxLength={200} disabled={disabled}
        value={f.delivered_to} onChange={(e) => setF({ ...f, delivered_to: e.target.value })} />
      <Button type="submit" size="sm" disabled={pending || disabled}>{t("deliver.save")}</Button>
      <ActionError state={state} />
    </form>
  );
}
