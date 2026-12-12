import { NextResponse, type NextRequest } from "next/server";

const PUBLIC = ["/login", "/invite", "/manifest.webmanifest", "/icon.svg", "/api/health", "/api/cron", "/sw.js"];

/**
 * Politique de sécurité du contenu à nonce (audit 2026-12-12) : plus de 'unsafe-inline' pour les scripts.
 * Un nonce aléatoire par requête est transmis à Next (en-tête de requête) qui l'appose sur ses propres scripts ;
 * toutes les pages sont rendues dynamiquement (la mise en page racine lit les cookies). Styles : attributs style
 * générés par les composants → 'unsafe-inline' conservé pour style-src uniquement.
 */
export function contentSecurityPolicy(nonce: string, dev = process.env.NODE_ENV !== "production"): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Redirection rapide sans session (la vérification réelle reste côté serveur, requireUser) et en-tête CSP à nonce. */
export function proxy(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);
  const { pathname } = req.nextUrl;
  const isPublic = PUBLIC.some((p) => pathname === p || pathname.startsWith(p + "/"));
  let res: NextResponse;
  if (!isPublic && !req.cookies.has("kbio_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    res = NextResponse.redirect(url);
  } else {
    const headers = new Headers(req.headers);
    headers.set("x-nonce", nonce);
    headers.set("Content-Security-Policy", csp);
    res = NextResponse.next({ request: { headers } });
  }
  // Les documents servis ont leur propre politique, plus stricte (bac à sable) : ne pas la remplacer
  if (!pathname.startsWith("/documents/")) res.headers.set("Content-Security-Policy", csp);
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"] };
