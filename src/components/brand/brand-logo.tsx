import { cn } from "@/lib/utils";

/**
 * Logo K'BIO ONE (wordmark + slogan), rendu en texte pour rester net à toutes les tailles.
 * Couleurs de la charte du logo : fond #1A2B3E, « K'BIO » blanc, « ONE » #7DC7C2, slogan #B3C3D0.
 * Conçu pour un fond sombre (barre latérale, bandeau de connexion).
 */
export const BRAND_NAME = "K’BIO ONE";
export const BRAND_TAGLINE = "Executive Platform";

const SIZES = {
  sm: { word: "text-lg", tag: "text-[9px] tracking-[0.22em]", gap: "mt-0.5" },
  md: { word: "text-2xl", tag: "text-[10px] tracking-[0.24em]", gap: "mt-1" },
  lg: { word: "text-4xl", tag: "text-xs tracking-[0.28em]", gap: "mt-2" },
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
        <span className={cn("font-medium uppercase text-brand-tagline", s.tag, s.gap)} aria-hidden>
          {BRAND_TAGLINE}
        </span>
      )}
    </span>
  );
}
