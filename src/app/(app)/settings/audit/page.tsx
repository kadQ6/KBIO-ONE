import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("audit");
const PAGE_SIZE = 50;

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ before?: string }> }) {
  await requirePage("audit.view");
  const sp = await searchParams;
  const before = sp.before && /^\d+$/.test(sp.before) ? sp.before : null;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const rows = await dbAsCurrentUser((tx) => tx`
    SELECT a.id, a.occurred_at, a.table_name, a.operation, a.changes, a.source, u.full_name
    FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id
    WHERE ${before ? tx`a.id < ${before}` : tx`true`}
    ORDER BY a.id DESC LIMIT ${PAGE_SIZE + 1}`);
  const hasMore = rows.length > PAGE_SIZE;
  const page = rows.slice(0, PAGE_SIZE);
  if (page.length === 0) return <EmptyState title={t("settings.auditEmpty")} />;
  return (
    <>
      <div tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-surface focus-visible:outline-2 focus-visible:outline-accent">
        <table className="w-full text-sm">
          <thead className="bg-surface-2 text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-2">{t("settings.auditCols.date")}</th>
              <th className="px-3 py-2">{t("settings.auditCols.actor")}</th>
              <th className="px-3 py-2">{t("settings.auditCols.object")}</th>
              <th className="px-3 py-2">{t("settings.auditCols.operation")}</th>
              <th className="px-3 py-2">{t("settings.auditCols.changes")}</th>
            </tr>
          </thead>
          <tbody>
            {page.map((r) => (
              <tr key={r.id} className="border-t border-border align-top">
                <td className="whitespace-nowrap px-3 py-2">{fmt.dateTime(new Date(r.occurred_at), { dateStyle: "short", timeStyle: "short" })}</td>
                <td className="px-3 py-2">{r.full_name ?? r.source}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.table_name}</td>
                <td className="px-3 py-2">{r.operation}</td>
                <td className="max-w-md px-3 py-2"><code className="line-clamp-3 break-all text-xs text-muted">{JSON.stringify(r.changes)}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasMore && (
        <div className="mt-3 flex justify-end">
          <Link className="text-sm text-accent underline" href={`/settings/audit?before=${page[page.length - 1]!.id}`}>{t("common.next")} →</Link>
        </div>
      )}
    </>
  );
}
