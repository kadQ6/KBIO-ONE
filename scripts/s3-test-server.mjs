// Serveur S3 local pour tests/E2E (s3rver) : node scripts/s3-test-server.mjs [port] — bucket « kbio-test », identifiants S3RVER/S3RVER.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import S3rver from "s3rver";
const port = Number(process.argv[2] ?? 4569);
await new S3rver({ port, address: "127.0.0.1", silent: true, directory: mkdtempSync(path.join(tmpdir(), "kbio-s3-")), configureBuckets: [{ name: "kbio-test" }] }).run();
console.log(`S3 de test sur http://127.0.0.1:${port} (bucket kbio-test)`);
