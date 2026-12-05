import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface Column<T> { key: string; header: string; render: (row: T) => ReactNode; className?: string; hideOnMobile?: boolean }

/** Tableau dense et responsive (colonnes secondaires masquées sur mobile). */
export function DataTable<T>({ rows, columns, rowKey, rowClassName }: { rows: T[]; columns: Column<T>[]; rowKey: (r: T) => string; rowClassName?: (r: T) => string | undefined }) {
  return (
    <div tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-surface focus-visible:outline-2 focus-visible:outline-accent">
      <table className="w-full text-sm">
        <thead className="bg-surface-2 text-left text-xs uppercase tracking-wide text-muted">
          <tr>{columns.map((c) => <th key={c.key} scope="col" className={cn("px-3 py-2 font-medium", c.hideOnMobile && "hidden md:table-cell", c.className)}>{c.header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className={cn("border-t border-border align-top hover:bg-surface-2/50", rowClassName?.(r))}>
              {columns.map((c) => <td key={c.key} className={cn("px-3 py-2", c.hideOnMobile && "hidden md:table-cell", c.className)}>{c.render(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
