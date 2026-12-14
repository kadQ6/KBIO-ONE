import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const prod = process.env.NODE_ENV === "production";
/** La politique CSP (à nonce, sans 'unsafe-inline' pour les scripts) est posée par src/proxy.ts, requête par requête. */
const securityHeaders = [
  ...(prod ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
];

const config: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["postgres"],
  // Téléversements par Server Action (photos 10 Mo, PDF et imports 20 Mo : MAX_UPLOAD_BYTES) : la limite par défaut (1 Mo)
  // refusait tout fichier plus gros. 21 Mo laissent la marge du multipart ; nginx plafonne à 25 Mo (deploy/nginx-*.conf).
  experimental: { serverActions: { bodySizeLimit: "21mb" } },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default withNextIntl(config);
