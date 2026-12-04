import "dotenv/config";
import postgres from "postgres";
import { migrateUp } from "../../scripts/migrate-lib";

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL manquant");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS app CASCADE; CREATE SCHEMA public;");
  await sql.end();
  await migrateUp(url, () => {});
}
