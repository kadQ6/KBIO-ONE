import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { withUser } from "@/lib/db";
import { buildComparisonWorkbook } from "@/lib/export/comparison-xlsx";
import { loadComparison } from "@/lib/queries/business";

export const dynamic = "force-dynamic";

/** Export Excel du comparatif, ligne par ligne, modifiable. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await getCurrentUser();
  const { id } = await params;
  if (!u || !can(u.role, "business.view") || !/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse(null, { status: 404 });
  const data = await withUser({ userId: u.userId, tenantId: u.tenantId }, (tx) => loadComparison(tx, id));
  if (!data) return new NextResponse(null, { status: 404 });
  const buf = await buildComparisonWorkbook(data);
  const name = `comparatif-${data.rfq.opp_code}-${(data.rfq.lot ?? data.rfq.title).replace(/[^\w.-]+/g, "_").slice(0, 40)}.xlsx`;
  return new NextResponse(Buffer.from(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
