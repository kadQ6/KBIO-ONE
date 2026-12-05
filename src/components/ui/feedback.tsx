import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Inbox, Info } from "lucide-react";
import { cn } from "@/lib/utils";

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border p-10 text-center">
      <Inbox className="h-8 w-8 text-muted" aria-hidden />
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
      {action}
    </div>
  );
}

const tones = {
  info: { icon: Info, cls: "border-info/40 bg-info/10 text-info" },
  ok: { icon: CheckCircle2, cls: "border-ok/40 bg-ok/10 text-ok" },
  warn: { icon: AlertTriangle, cls: "border-warn/40 bg-warn/10 text-warn" },
  danger: { icon: AlertTriangle, cls: "border-danger/40 bg-danger/10 text-danger" },
} as const;

export function Alert({ tone = "info", children, className }: { tone?: keyof typeof tones; children: ReactNode; className?: string }) {
  const { icon: Icon, cls } = tones[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("flex items-start gap-2 rounded-md border px-3 py-2 text-sm", cls, className)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="text-fg [&_a]:underline">{children}</div>
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "ok" | "warn" | "danger" | "info" | "accent"; children: ReactNode }) {
  const map = {
    neutral: "bg-surface-2 text-muted", ok: "bg-ok/15 text-ok", warn: "bg-warn/15 text-warn",
    danger: "bg-danger/15 text-danger", info: "bg-info/15 text-info", accent: "bg-accent/15 text-accent",
  };
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", map[tone])}>{children}</span>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded bg-surface-2", className)} aria-hidden />;
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ children, className, id }: { children: ReactNode; className?: string; id?: string }) {
  return <section id={id} className={cn("rounded-lg border border-border bg-surface p-4", className)}>{children}</section>;
}
