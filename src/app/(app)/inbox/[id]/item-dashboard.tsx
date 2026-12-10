import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Panel, StatTile, type FocusKind, type Tone } from "@/components/today/dashboard";
import { daysBetween, isoDayIn } from "@/lib/domain/today";

type R = Record<string, unknown>;

/**
 * Message Inbox — tableau de bord (2026-12-10) : état et ancienneté, pièces jointes conservées, suggestion de rattachement ;
 * « À faire maintenant » (propriétaire du message) = rattacher (au projet suggéré ou à choisir), répondre, relancer un envoi
 * en échec, extraction assistée disponible, pièces non conservées.
 */
export async function ItemDashboard({ it, atts, ignored, topCode, confidence, drafts, mine, ai, extracted, today, timeZone }: {
  it: R; atts: R[]; ignored: string[]; topCode: string | null; confidence: string; drafts: R[]; mine: boolean; ai: boolean; extracted: boolean; today: string; timeZone: string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const received = isoDayIn(timeZone, it.received_at instanceof Date ? it.received_at : new Date(String(it.received_at)));
  const age = daysBetween(received, today);
  const pending = it.status === "a_traiter";
  const size = atts.reduce((a, x) => a + Number(x.size_bytes ?? 0), 0);
  const failed = drafts.filter((d) => d.status === "echec");

  const focus: { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string }[] = [];
  if (mine && pending) {
    focus.push(topCode
      ? { key: "attach", kind: "action", href: "#rattacher", cta: t("itemDash.cta.attach"), title: t("itemDash.f.attachTo", { code: topCode }), sub: t("itemDash.confidence", { level: confidence }) }
      : { key: "attach", kind: "action", href: "#rattacher", cta: t("itemDash.cta.choose"), title: t("itemDash.f.attach"), sub: t("itemDash.f.attachSub") });
    if (it.source === "email" && drafts.length === 0) focus.push({ key: "reply", kind: "business", href: "#reponse", cta: t("itemDash.cta.reply"), title: t("itemDash.f.reply"), sub: t("itemDash.f.replySub") });
    if (ai && !extracted && atts.length > 0) focus.push({ key: "ai", kind: "action", href: "#extraction", cta: t("itemDash.cta.extract"), title: t("itemDash.f.extract"), sub: t("itemDash.f.extractSub") });
  }
  for (const d of failed.slice(0, 2)) focus.push({ key: `d-${d.id}`, kind: "risk", href: "/inbox?view=brouillons", cta: t("itemDash.cta.see"), title: t("itemDash.f.failed", { subject: String(d.subject) }), sub: t("itemDash.f.failedSub") });
  if (ignored.length > 0) focus.push({ key: "ign", kind: "po", href: "#pieces", cta: t("itemDash.cta.see"), title: t("itemDash.f.ignored", { n: ignored.length }), sub: ignored.slice(0, 3).join(", ") });

  const tone: Tone | null = pending ? (age >= 7 ? "danger" : age >= 2 ? "warn" : null) : null;
  return (
    <div className="mb-4">
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <StatTile label={t("itemDash.state")} value={t("itemDash.age", { n: age })}
          sub={pending ? t("itemDash.pendingSub") : t("itemDash.doneSub")} trend={tone ? { text: t("itemDash.waiting", { n: age }), tone } : null} />
        <StatTile label={t("itemDash.attachments")} value={fmt.number(atts.length)} href="#pieces"
          sub={t("itemDash.attachmentsSub", { size: fmt.number(size / 1024, { maximumFractionDigits: 0 }) })}
          trend={ignored.length ? { text: t("itemDash.ignored", { n: ignored.length }), tone: "warn" } : null} />
        <StatTile label={t("itemDash.suggestion")} value={topCode ?? "—"} href="#suggestion" sub={t("itemDash.confidence", { level: confidence })} />
      </div>
      <Panel id="message-a-faire" title={t("itemDash.focus")}>
        {focus.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
            <p className="font-medium">{pending ? t("itemDash.notMine") : t("itemDash.allClear")}</p></div>
        ) : <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>}
      </Panel>
    </div>
  );
}
