import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Panel, Ring, StatTile, type FocusKind } from "@/components/today/dashboard";
import { D } from "@/lib/domain/money";
import { daysBetween } from "@/lib/domain/today";
import { cn, isoDay } from "@/lib/utils";

type R = Record<string, unknown>;
const SENT = ["envoyee", "recue_partielle", "recue"];

/**
 * Fiche commande — tableau de bord (2026-12-09) : montant commandé (et contre-valeur projet au taux daté), réception en valeur, facturé
 * (profils finances uniquement, sinon « — »), délai depuis la commande ; « À faire maintenant » = prochaine étape du flux
 * demande → approbation → envoi → réception → facture, taux de change non daté, facture attendue ou au-delà de la commande ;
 * flux d'achat vérifié sur les données et réception par ligne. Données réelles (RLS) uniquement.
 */
export async function PoDashboard({ po, lines, receipts, invoices, seeFinance, projectCurrency, today, canApprove, canSend, canEdit, tilesOnly = false }: {
  po: R; lines: R[]; receipts: R[]; invoices: R[]; seeFinance: boolean; projectCurrency: string; today: string; canApprove: boolean; canSend: boolean; canEdit: boolean;
  /** Dossier d'achat (2026-12-18) : chiffres clés seuls ; l'étape suivante et le flux sont portés par le bandeau du dossier. */ tilesOnly?: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const ccy = String(po.currency);
  const status = String(po.status);
  const money = (v: number, c = ccy) => fmt.number(v, { style: "currency", currency: c });
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });

  const total = lines.reduce((a, l) => a.plus(D(String(l.quantity)).mul(String(l.unit_price))), D(0));
  const tax = lines.reduce((a, l) => a.plus(D(String(l.quantity)).mul(String(l.unit_price)).mul(String(l.tax_pct)).div(100)), D(0));
  const received = lines.reduce((a, l) => a.plus(D(String(l.received_qty)).mul(String(l.unit_price))), D(0));
  const full = lines.filter((l) => Number(l.received_qty) >= Number(l.quantity)).length;
  const remaining = lines.length - full;
  const validInv = invoices.filter((i) => i.status === "validee");
  const billed = validInv.reduce((a, i) => a.plus(D(String(i.amount_ht)).mul(i.kind === "avoir" ? -1 : 1)), D(0));
  const drafts = invoices.filter((i) => i.status === "brouillon");
  const totalN = total.toNumber();
  const pct = (v: number) => (totalN > 0 ? Math.round((v / totalN) * 100) : 0);
  const lastReceipt = receipts[0] ? isoDay(receipts[0].received_on) : null;
  const orderedOn = po.ordered_on ? isoDay(po.ordered_on) : null;
  const age = orderedOn ? daysBetween(orderedOn, today) : null;
  const foreign = ccy !== projectCurrency;
  const fxDated = !!po.fx_date;
  const overBilled = seeFinance && billed.gt(total.mul(1.01));
  const toInvoice = received.minus(billed);
  const cancelled = status === "annulee";

  type Step = { key: string; ok: boolean };
  const steps: Step[] = [
    { key: "lines", ok: lines.length > 0 },
    { key: "approved", ok: status !== "demande" && !cancelled },
    { key: "sent", ok: SENT.includes(status) },
    { key: "received", ok: status === "recue" },
    ...(seeFinance ? [{ key: "invoiced", ok: totalN > 0 && billed.gte(total.mul(0.99)) }] : []),
  ];
  const okSteps = steps.filter((s) => s.ok).length;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const focus: Focus[] = [];
  if (!cancelled) {
    if (status === "demande" && lines.length === 0) focus.push({ key: "lines", kind: "action", title: t("poDash.f.lines"), sub: t("poDash.f.linesSub"), href: "#commande-lignes", cta: t("poDash.cta.add") });
    if (status === "demande" && lines.length > 0) focus.push({ key: "approve", kind: "po", title: t("poDash.f.approve"), sub: canApprove ? t("poDash.f.approveSub", { amount: money(totalN) }) : t("poDash.f.approveOther"), href: "#commande-lignes", cta: canApprove ? t("poDash.cta.approve") : t("poDash.cta.open") });
    if (status === "approuvee") focus.push({ key: "send", kind: "po", title: t("poDash.f.send"), sub: canSend ? t("poDash.f.sendSub") : t("poDash.f.sendOther"), href: "#commande-lignes", cta: canSend ? t("poDash.cta.send") : t("poDash.cta.open") });
    if ((status === "envoyee" || status === "recue_partielle") && remaining > 0) focus.push({ key: "receive", kind: "po", title: t("poDash.f.receive", { n: remaining }),
      sub: age !== null ? t("poDash.f.receiveSub", { days: age }) : t("poDash.f.receiveNoDate"), href: "#commande-lignes", cta: canEdit ? t("poDash.cta.receive") : t("poDash.cta.open") });
    if (foreign && !fxDated) focus.push({ key: "fx", kind: "action", title: t("poDash.f.fx", { from: ccy, to: projectCurrency }), sub: t("poDash.f.fxSub"), href: "#commande-lignes", cta: t("poDash.cta.open") });
    if (overBilled) focus.push({ key: "over", kind: "risk", title: t("poDash.f.over"), sub: t("poDash.f.overSub", { billed: money(billed.toNumber()), total: money(totalN) }), href: "#commande-factures", cta: t("poDash.cta.check") });
    for (const i of drafts) focus.push({ key: `draft-${i.id}`, kind: "action", title: t("poDash.f.draft", { number: String(i.number) }), sub: money(Number(i.amount_ht), String(i.currency)), href: `/finance/invoices/${i.id}`, cta: t("poDash.cta.validate") });
    if (seeFinance && !overBilled && (status === "recue" || status === "recue_partielle") && toInvoice.gt(total.mul(0.01))) focus.push({ key: "invoice", kind: "po", title: t("poDash.f.invoice"),
      sub: t("poDash.f.invoiceSub", { amount: money(toInvoice.toNumber()) }), href: "#commande-factures", cta: t("poDash.cta.open") });
  }

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("poDash.ordered")} value={money(totalN)}
          sub={foreign
            ? (fxDated ? t("poDash.converted", { amount: money(total.mul(String(po.fx_rate)).toNumber(), projectCurrency), date: d(isoDay(po.fx_date)) }) : t("poDash.fxMissing"))
            : t("poDash.orderedSub", { n: lines.length, ttc: money(total.plus(tax).toNumber()) })}
          trend={foreign && !fxDated && !cancelled ? { text: t("poDash.fxUndated"), tone: "warn" } : null} />
        <StatTile label={t("poDash.receivedTile")} value={totalN > 0 ? `${pct(received.toNumber())} %` : "—"}
          sub={t("poDash.receivedSub", { full, n: lines.length, amount: money(received.toNumber()) })}
          trend={lastReceipt ? { text: t("poDash.lastReceipt", { date: d(lastReceipt) }), tone: "neutral" } : null}>
          {totalN > 0 ? <Ring value={received.toNumber()} max={totalN} label={t("poDash.receivedRing", { pct: pct(received.toNumber()) })} /> : null}
        </StatTile>
        <StatTile label={t("poDash.invoicedTile")} value={seeFinance ? money(billed.toNumber()) : "—"} href={seeFinance ? "#commande-factures" : undefined}
          sub={seeFinance ? t("poDash.invoicedSub", { pct: pct(billed.toNumber()), drafts: drafts.length }) : t("poDash.financeOnly")}
          trend={overBilled ? { text: t("poDash.overBilled"), tone: "danger" } : null}>
          {seeFinance && totalN > 0 ? <Ring value={Math.min(billed.toNumber(), totalN)} max={totalN} label={t("poDash.invoicedRing", { pct: pct(billed.toNumber()) })} /> : null}
        </StatTile>
        <StatTile label={t("poDash.age")} value={age !== null ? t("poDash.days", { n: age }) : "—"}
          sub={orderedOn ? t("poDash.orderedOn", { date: d(orderedOn) }) : t("poDash.notOrdered")}
          trend={status === "envoyee" && age !== null && age > 30 ? { text: t("poDash.noReceipt"), tone: "warn" } : null} />
      </div>
      {!tilesOnly && <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="commande-a-faire" title={t("poDash.focus")} className="lg:col-span-3">
          {cancelled ? <p className="text-sm text-muted">{t("poDash.cancelled")}</p> : focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("poDash.allClear")}</p></div>
          ) : (
            <ol className="space-y-2">
              {focus.slice(0, 5).map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}
            </ol>
          )}
          {focus.length > 5 && <p className="mt-2 text-xs text-muted">{t("poDash.more", { n: focus.length - 5 })}</p>}
        </Panel>
        <Panel id="commande-flux" title={t("poDash.flow", { ok: okSteps, total: steps.length })} className="lg:col-span-2">
          <ul className="mb-4 space-y-1.5 text-sm">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={s.ok ? "text-ok" : "text-muted"}>{s.ok ? "✓" : "○"}</span>
                <span>{t(`poDash.step.${s.key}`)}</span>
                <span className="sr-only">{s.ok ? t("poDash.done") : t("poDash.todo")}</span>
              </li>
            ))}
          </ul>
          <h3 className="mb-2 text-xs font-medium text-muted">{t("poDash.byLine")}</h3>
          {lines.length === 0 ? <p className="text-sm text-muted">{t("poDash.noLines")}</p> : (
            <ul className="space-y-2" aria-label={t("poDash.byLine")}>
              {lines.slice(0, 8).map((l) => {
                const q = Number(l.quantity), r = Number(l.received_qty);
                const w = q > 0 ? Math.min(100, Math.round((r / q) * 100)) : 0;
                return (
                  <li key={String(l.id)} className="text-xs" title={`${String(l.designation)} : ${fmt.number(r)} / ${fmt.number(q)}`}>
                    <div className="mb-0.5 flex justify-between gap-2"><span className="truncate">{String(l.designation)}</span>
                      <span className="whitespace-nowrap text-muted">{fmt.number(r)} / {fmt.number(q)}</span></div>
                    <div className="h-2.5 rounded-r bg-surface-2"><div className={cn("h-2.5 rounded-r", r >= q ? "bg-ok" : "bg-accent")} style={{ width: `${w}%` }} /></div>
                  </li>
                );
              })}
            </ul>
          )}
          {lines.length > 8 && <p className="mt-2 text-xs text-muted">{t("poDash.more", { n: lines.length - 8 })}</p>}
        </Panel>
      </div>}
    </>
  );
}
