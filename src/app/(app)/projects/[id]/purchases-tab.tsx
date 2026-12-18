import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, Card, EmptyState } from "@/components/ui/feedback";
import { DeleteRow, PoActions } from "@/components/finance/finance-client";
import type { Tx } from "@/lib/db";
import { D } from "@/lib/domain/money";
import { loadOptions } from "@/lib/queries/options";
import { serverToday } from "@/lib/time/server";

type R = Record<string, unknown>;

export async function loadPurchases(tx: Tx, projectId: string) {
  const pos = await tx`SELECT po.*, o.name AS supplier_name, u.full_name AS approver FROM purchase_orders po JOIN organizations o ON o.id = po.supplier_org_id
    LEFT JOIN users u ON u.id = po.approved_by WHERE po.project_id = ${projectId} ORDER BY po.created_at DESC`;
  const lines = await tx`SELECT l.* FROM po_lines l JOIN purchase_orders po ON po.id = l.po_id WHERE po.project_id = ${projectId} ORDER BY l.line_no`;
  const receipts = await tx`SELECT r.*, u.full_name AS author FROM receipts r JOIN po_lines l ON l.id = r.po_line_id JOIN purchase_orders po ON po.id = l.po_id
    LEFT JOIN users u ON u.id = r.created_by WHERE po.project_id = ${projectId} ORDER BY r.received_on DESC`;
  // Facturé par commande : visible seulement si l'utilisateur lit les finances (RLS)
  const billed = await tx`SELECT po_id, sum(CASE WHEN kind = 'avoir' THEN -1 ELSE 1 END * amount_ht)::text AS ht FROM invoices
    WHERE project_id = ${projectId} AND po_id IS NOT NULL AND status = 'validee' GROUP BY po_id`;
  const options = await loadOptions(tx, ["suppliers"]);
  return { pos, lines, receipts, billed, options };
}

export async function PurchasesTab({ projectId, currency, data, canEdit, canApprove, canSend }: {
  projectId: string; currency: string; data: Awaited<ReturnType<typeof loadPurchases>>; canEdit: boolean; canApprove: boolean; canSend: boolean;
}) {
  const t = await getTranslations();
  const ctx = { project_id: projectId };
  return (
    <>
      {canEdit && <div className="mb-3 flex justify-end">
        <CreateRecordButton kind="purchaseOrder" title={t("finance.po.new")} label={t("finance.po.new")} context={ctx} options={data.options} defaults={{ currency }} />
      </div>}
      {data.pos.length === 0 ? <EmptyState title={t("finance.po.empty")} /> : (
        <div className="space-y-4">
          {data.pos.map((po) => <PoCard key={String(po.id)} po={po as R} data={data} currency={currency} canEdit={canEdit} canApprove={canApprove} canSend={canSend} linkToSheet />)}
        </div>
      )}
    </>
  );
}

type PurchasesData = Awaited<ReturnType<typeof loadPurchases>>;

/** Carte d'une commande : lignes, réceptions, total, reçu, facturé. Partagée entre l'onglet Achats du projet et la fiche commande. */
export async function PoCard({ po, data, currency, canEdit, canApprove, canSend, linkToSheet = false, hideReceive = false }: {
  po: R; data: { lines: R[]; receipts: R[]; billed: R[]; options: PurchasesData["options"] }; currency: string; canEdit: boolean; canApprove: boolean; canSend: boolean; linkToSheet?: boolean;
  /** Dossier d'achat : la réception se fait à l'étape 4, pas dans la carte des lignes. */ hideReceive?: boolean;
}) {
  const today = await serverToday();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const ctx = { project_id: String(po.project_id) };
    const lines = data.lines.filter((l) => l.po_id === po.id);
    const total = lines.reduce((a, l) => a.plus(D(l.quantity as string).mul(l.unit_price as string)), D(0));
    const received = lines.reduce((a, l) => a.plus(D(l.received_qty as string).mul(l.unit_price as string)), D(0));
    const billed = data.billed.find((b) => b.po_id === po.id)?.ht as string | undefined;
    const draft = po.status === "demande";
    const receivable = po.status === "envoyee" || po.status === "recue_partielle";
    return (
      <Card key={String(po.id)}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-medium">
              {canEdit && draft ? <EditRecordTrigger kind="purchaseOrder" title={String(po.reference)} initial={po as R} context={ctx} options={data.options}>{String(po.reference)}</EditRecordTrigger> : linkToSheet ? <Link href={`/purchases/orders/${po.id}`} className="hover:underline">{String(po.reference)}</Link> : String(po.reference)}
              {" "}<StatusBadge kind="poStatus" value={String(po.status)} />
              {linkToSheet && canEdit && draft && <Link href={`/purchases/orders/${po.id}`} aria-label={t("poDash.openSheet", { ref: String(po.reference) })}
                className="ml-2 text-xs font-normal text-accent hover:underline">{t("poDash.sheet")} ›</Link>}
            </h2>
            <p className="text-xs text-muted">{[po.supplier_name, po.currency, po.ordered_on ? `${t("fields.ordered_on")} ${d(po.ordered_on)}` : null,
              po.budget_category ? t(`enums.budgetCategory.${po.budget_category}`) : null, po.approver ? `✓ ${po.approver}` : null,
              po.currency !== currency ? `${t("fields.fx_rate")} ${Number(po.fx_rate)} (${po.fx_source ?? ""} ${d(po.fx_date)})` : null].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && <PoActions id={String(po.id)} status={String(po.status)} canApprove={canApprove} canSend={canSend} />}
            {canEdit && draft && <CreateRecordButton kind="poLine" title={t("finance.po.addLine")} label={t("finance.po.addLine")} size="sm" variant="outline"
              context={{ po_id: String(po.id) }} defaults={{ line_no: String(lines.length + 1) }} />}
          </div>
        </div>
        {lines.length > 0 && (
          <DataTable rows={lines} rowKey={(l) => String(l.id)} columns={[
            { key: "no", header: "#", className: "text-xs text-muted", render: (l) => String(l.line_no) },
            { key: "des", header: t("fields.designation"), render: (l) => canEdit && draft
              ? <EditRecordTrigger kind="poLine" title={String(l.designation)} initial={l} context={{ po_id: String(po.id) }}>{String(l.designation)}</EditRecordTrigger> : String(l.designation) },
            { key: "qty", header: t("finance.po.ordered"), className: "text-right", render: (l) => fmt.number(Number(l.quantity)) },
            { key: "rec", header: t("finance.po.received"), className: "text-right", render: (l) => <span className={Number(l.received_qty) < Number(l.quantity) && Number(l.received_qty) > 0 ? "text-warn" : undefined}>{fmt.number(Number(l.received_qty))}</span> },
            { key: "pu", header: t("fields.unit_price"), className: "whitespace-nowrap text-right", render: (l) => money(l.unit_price, String(po.currency)) },
            { key: "act", header: "", className: "text-right", render: (l) => <>
              {canEdit && !hideReceive && receivable && Number(l.received_qty) < Number(l.quantity) && (
                <CreateRecordButton kind="receipt" title={`${t("finance.po.receive")} — ${l.designation}`} label={t("finance.po.receive")} size="sm" variant="ghost"
                  context={{ po_line_id: String(l.id) }} defaults={{ received_on: today, quantity: String(Number(l.quantity) - Number(l.received_qty)) }} />
              )}
              {canEdit && draft && <DeleteRow kind="poLine" id={String(l.id)} />}
            </> },
          ]} />
        )}
        <p className="mt-2 flex flex-wrap gap-x-4 text-sm">
          <span>{t("finance.po.total")} : <strong>{money(total.toString(), String(po.currency))}</strong></span>
          <span>{t("finance.po.received")} : {money(received.toString(), String(po.currency))}</span>
          {billed !== undefined && <span>{t("finance.po.invoiced")} : {money(billed, String(po.currency))}
            {D(billed).gt(total.mul(1.01)) && <span className="ml-1"><Badge tone="danger">{t("finance.invoices.priceAlert")}</Badge></span>}</span>}
        </p>
        {data.receipts.some((r) => lines.some((l) => l.id === r.po_line_id)) && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-xs text-accent">{t("finance.po.receipts")}</summary>
            <ul className="mt-1 space-y-1">
              {data.receipts.filter((r) => lines.some((l) => l.id === r.po_line_id)).map((r) => {
                const l = lines.find((x) => x.id === r.po_line_id)!;
                return <li key={String(r.id)} className="flex items-center gap-2">{d(r.received_on)} · {String(l.designation)} × {fmt.number(Number(r.quantity))}
                  <span className="text-xs text-muted">{String(r.author ?? "")}{r.notes ? ` — ${r.notes}` : ""}</span>
                  {canEdit && <DeleteRow kind="receipt" id={String(r.id)} />}</li>;
              })}
            </ul>
          </details>
        )}
      </Card>
    );
}
