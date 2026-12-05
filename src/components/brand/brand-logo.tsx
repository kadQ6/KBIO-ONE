import { cn } from "@/lib/utils";

/**
 * Logo K'BIO ONE (wordmark + slogan), rendu en texte pour rester net à toutes les tailles.
 * Couleurs de la charte du logo : fond #1A2B3E, « K'BIO » blanc, « ONE » #7DC7C2, slogan #B3C3D0.
 * Conçu pour un fond sombre (barre latérale, bandeau de connexion).
 */
export const BRAND_NAME = "K’BIO ONE";
export const BRAND_TAGLINE = "Executive Platform";

// Le slogan est réparti lettre par lettre sur la largeur exacte du wordmark (jamais plus large).
const SIZES = {
  sm: { word: "text-lg", tag: "text-[7px]", gap: "mt-1" },
  md: { word: "text-2xl", tag: "text-[9px]", gap: "mt-1.5" },
  lg: { word: "text-4xl", tag: "text-[13px]", gap: "mt-2" },
} as const;

interface Props {
  size?: keyof typeof SIZES;
  tagline?: boolean;
  className?: string;
}

export function BrandLogo({ size = "md", tagline = true, className }: Props) {
  const s = SIZES[size];
  return (
    <span className={cn("inline-flex flex-col leading-none select-none", className)} aria-label={BRAND_NAME} role="img">
      <span className={cn("font-extrabold tracking-tight", s.word)} aria-hidden>
        <span className="text-white">K’BIO</span>{" "}
        <span className="text-brand-accent">ONE</span>
      </span>
      {tagline && (
        // w-0 + min-w-full : le slogan prend la largeur du wordmark sans jamais l'élargir.
        <span className={cn("flex w-0 min-w-full justify-between font-medium uppercase text-brand-tagline", s.tag, s.gap)} aria-hidden>
          {Array.from(BRAND_TAGLINE.toUpperCase()).map((ch, i) => (
            <span key={i}>{ch === " " ? "\u00a0" : ch}</span>
          ))}
        </span>
      )}
    </span>
  );
}
