import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Badge, Card } from "@/components/ui/feedback";
import { AddToFleetButton } from "./fleet-client";

/** Lignes reçues ↔ parc : unités reçues, équipements déjà au parc (liens), ajout sans ressaisie. Masqué si rien n'est reçu. */
export async function FleetCard({ lines, fleet, canAdd }: {
  lines: { id: string; line_no: number; designation: string; received: number }[];
  fleet: { id: string; code: string; lineId: string; receivedOn: string | null; archived?: boolean }[];
  canAdd: boolean;
}) {
  const t = await getTranslations("fleet");
  const rows = lines.filter((l) => l.received > 0 || fleet.some((e) => e.lineId === l.id));
  if (rows.length === 0) return null;
  return (
    <Card className="mt-4">
      <h2 id="commande-parc" className="mb-1 scroll-mt-20 text-sm font-semibold">{t("title")}</h2>
      <p className="mb-3 text-xs text-muted">{t("help")}</p>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-muted"><th className="py-1">#</th><th className="py-1">{t("line")}</th><th className="py-1 text-right">{t("received")}</th><th className="py-1">{t("inFleet")}</th><th /></tr></thead>
        <tbody className="divide-y divide-border">
          {rows.map((l) => {
            const eqs = fleet.filter((e) => e.lineId === l.id);
            // Audit 2026-12 : un équipement archivé garde son unité reçue (pas de nouvelle entrée au parc à sa place)
            const todo = l.received - eqs.length;
            return (
              <tr key={l.id} data-line={l.line_no}>
                <td className="py-1.5 text-xs text-muted">{l.line_no}</td>
                <td className="py-1.5">{l.designation}</td>
                <td className="py-1.5 text-right tabular-nums">{l.received}</td>
                <td className="py-1.5">{eqs.length === 0 ? <span className="text-muted">—</span> : eqs.map((e, i) => (
                  <span key={e.id} data-receipt={e.receivedOn ?? "aucune"}>{i > 0 && ", "}<Link href={`/biomedical/equipment/${e.id}`} className="font-mono text-xs text-accent hover:underline">{e.code}</Link>
                    {e.archived ? <span data-archived className="text-xs text-muted"> ({t("archived")})</span> : null}
                    {/* Audit 2026-12 : réception effective de chaque unité */}
                    {e.receivedOn ? <span className="text-xs text-muted"> ({t("receivedOn", { date: e.receivedOn })})</span> : <> <Badge tone="warn">{t("noReceipt")}</Badge></>}</span>))}</td>
                <td className="py-1.5 text-right">{canAdd && todo > 0 ? <AddToFleetButton lineId={l.id} label={t("add", { n: todo, line: l.line_no })} /> : null}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
