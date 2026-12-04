import "dotenv/config";
import postgres from "postgres";
import { migrateUp } from "./migrate-lib";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL manquant");
if (process.env.NODE_ENV === "production" || /prod/i.test(url)) throw new Error("Refus : reset interdit en production");
const sql = postgres(url, { max: 1, onnotice: () => {} });
await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS app CASCADE; CREATE SCHEMA public;");
await sql.end();
await migrateUp(url);
console.log("Base réinitialisée. Lancez `npm run db:seed` pour les données fictives.");
