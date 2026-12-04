import "server-only";
import postgres from "postgres";

declare global {
  var __kbioSql: postgres.Sql | undefined;
}

function create(): postgres.Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL manquant");
  return postgres(url, {
    max: Number(process.env.DB_POOL_MAX ?? 10),
    idle_timeout: 20,
    onnotice: () => {},
    types: { numeric: { to: 1700, from: [1700], serialize: (v: string) => v, parse: (v: string) => v } },
  });
}

/** Pool unique (réutilisé en dev pour survivre au HMR). Ne jamais exposer au client. */
export function getSql(): postgres.Sql {
  globalThis.__kbioSql ??= create();
  return globalThis.__kbioSql;
}
