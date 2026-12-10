import "server-only";
import type { Tx } from "@/lib/db";
import { buildReport, type ReportContent, type ReportInput } from "./report";
import { serverToday } from "@/lib/time/server";

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

/** Charge les faits d'un projet sous RLS (seul ce que l'utilisateur peut voir). */
export async function loadReportInput(tx: Tx, projectId: string): Promise<ReportInput | null> {
  const [p] = await tx`SELECT p.id, p.code, p.title, p.status::text, u.full_name AS manager FROM projects p LEFT JOIN users u ON u.id = p.manager_id WHERE p.id = ${projectId}`;
  if (!p) return null;
  const [activities, actions, risks, reservations, milestones] = await Promise.all([
    tx`SELECT id, kind, occurred_on::text, title, body FROM activities WHERE project_id = ${projectId} ORDER BY occurred_on DESC, created_at DESC LIMIT 500`,
    tx`SELECT a.id, a.title, a.status, a.priority, a.due_date::text, u.full_name AS owner, a.created_at, a.completed_at, a.source_activity_id
       FROM actions a LEFT JOIN users u ON u.id = a.owner_id WHERE a.project_id = ${projectId} LIMIT 1000`,
    tx`SELECT r.id, r.title, r.status, r.criticity, r.mitigation, u.full_name AS owner, r.created_at, r.source_activity_id
       FROM risks r LEFT JOIN users u ON u.id = r.owner_id WHERE r.project_id = ${projectId} LIMIT 500`,
    tx`SELECT id, title, status, is_blocking, created_at FROM reservations WHERE project_id = ${projectId} LIMIT 500`,
    tx`SELECT id, title, status, due_date::text FROM milestones WHERE project_id = ${projectId} LIMIT 500`,
  ]);
  return {
    project: { id: String(p.id), code: String(p.code), title: String(p.title), status: String(p.status), manager: (p.manager as string) ?? null },
    activities: activities.map((a) => ({ id: String(a.id), kind: String(a.kind), occurred_on: String(a.occurred_on), title: (a.title as string) ?? null, body: String(a.body) })),
    actions: actions.map((a) => ({ id: String(a.id), title: String(a.title), status: String(a.status), priority: Number(a.priority), due_date: (a.due_date as string) ?? null,
      owner: (a.owner as string) ?? null, created_at: iso(a.created_at)!, completed_at: iso(a.completed_at), source_activity_id: (a.source_activity_id as string) ?? null })),
    risks: risks.map((r) => ({ id: String(r.id), title: String(r.title), status: String(r.status), criticity: Number(r.criticity), mitigation: (r.mitigation as string) ?? null,
      owner: (r.owner as string) ?? null, created_at: iso(r.created_at)!, source_activity_id: (r.source_activity_id as string) ?? null })),
    reservations: reservations.map((r) => ({ id: String(r.id), title: String(r.title), status: String(r.status), is_blocking: Boolean(r.is_blocking), created_at: iso(r.created_at)! })),
    milestones: milestones.map((m) => ({ id: String(m.id), title: String(m.title), status: String(m.status), due_date: String(m.due_date) })),
  };
}

export async function computeReport(tx: Tx, projectId: string, period: { start: string; end: string }): Promise<ReportContent | null> {
  const input = await loadReportInput(tx, projectId);
  return input ? buildReport(input, period, (await serverToday())) : null;
}

/** Enregistre un instantané (brouillon) ; RLS : écriture projet requise. */
export async function generateReport(tx: Tx, tenantId: string, projectId: string, period: { start: string; end: string }): Promise<string | null> {
  const content = await computeReport(tx, projectId, period);
  if (!content) return null;
  const [r] = await tx`INSERT INTO project_reports (tenant_id, project_id, period_start, period_end, content)
    VALUES (${tenantId}, ${projectId}, ${period.start}, ${period.end}, ${tx.json(content as never)}) RETURNING id`;
  return String(r!.id);
}
