import "dotenv/config";
import postgres from "postgres";
import { enableAppLogin } from "./app-login-lib";

/** Déploiement : `DATABASE_URL` (propriétaire) + `APP_DB_PASSWORD` → kbio_app peut se connecter (lot D, 2026-12-11). */
const url = process.env.DATABASE_URL;
const password = process.env.APP_DB_PASSWORD;
if (!url) throw new Error("DATABASE_URL manquant");
if (!password) throw new Error("APP_DB_PASSWORD manquant");
const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  await enableAppLogin(sql, password);
  console.log("Connexion du rôle applicatif kbio_app activée.");
} finally {
  await sql.end();
}
