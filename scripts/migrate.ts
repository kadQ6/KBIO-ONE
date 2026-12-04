import "dotenv/config";
import { migrateDown, migrateUp } from "./migrate-lib";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL manquant");
const cmd = process.argv[2] ?? "up";
if (cmd === "up") await migrateUp(url);
else if (cmd === "down") await migrateDown(url);
else throw new Error(`Commande inconnue: ${cmd}`);
