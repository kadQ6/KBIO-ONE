/**
 * Copie des pièces entre le stockage local et S3, avec vérification d'intégrité (SHA-256 = clé). Idempotent.
 *   to-s3   <dossier> : envoie un dossier local (ex. storage/) vers le bucket (migration local → S3)
 *   from-s3 <dossier> : rapatrie le bucket dans un dossier local vide (sauvegarde)
 * Usage : npx tsx --conditions=react-server scripts/storage-sync.ts to-s3|from-s3 <dossier>   (variables S3_* lues dans .env)
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ListObjectsV2Command } from "@aws-sdk/client-s3";

const [mode, dir] = process.argv.slice(2);
if (!["to-s3", "from-s3"].includes(mode ?? "") || !dir) { console.error("Usage : storage-sync.ts to-s3|from-s3 <dossier>"); process.exit(2); }
process.env.STORAGE_DRIVER = "s3";
const st = await import("../src/lib/storage");
const KEY = /^[0-9a-f-]{36}\/[0-9a-f]{64}$/;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
let n = 0, bad = 0;

if (mode === "to-s3") {
  for (const t of await readdir(dir).catch(() => [])) {
    for (const h of await readdir(path.join(dir, t)).catch(() => [])) {
      const key = `${t}/${h}`;
      if (!KEY.test(key)) continue;
      const buf = await readFile(path.join(dir, key));
      if (sha(buf) !== h) { bad++; console.error(`Intégrité KO, ignoré : ${key}`); continue; }
      const r = await st.putObject(t, buf);
      if (r.key !== key) throw new Error(`clé inattendue ${r.key}`);
      await st.getObject(key); // relecture vérifiée
      n++;
    }
  }
} else {
  const { client, bucket, prefix } = st.s3();
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of page.Contents ?? []) {
      const key = (o.Key ?? "").slice(prefix.length);
      if (!KEY.test(key)) continue;
      const buf = await st.getObject(key).catch(() => null); // intégrité vérifiée par getObject
      if (!buf) { bad++; console.error(`Intégrité KO, ignoré : ${key}`); continue; }
      await mkdir(path.join(dir, path.dirname(key)), { recursive: true });
      await writeFile(path.join(dir, key), buf);
      n++;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}
console.log(`${n} fichier(s) copiés${bad ? `, ${bad} en erreur d'intégrité` : ""}.`);
process.exit(bad ? 1 : 0);
