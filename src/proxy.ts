import { NextResponse, type NextRequest } from "next/server";

const PUBLIC = ["/login", "/invite", "/manifest.webmanifest", "/icon.svg", "/api/health", "/api/cron", "/sw.js"];

/** Redirection rapide sans session. La vérification réelle reste côté serveur (requireUser). */
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p + "/"))) return NextResponse.next();
  if (!req.cookies.has("kbio_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"] };
