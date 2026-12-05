import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error pas de types publiés
import S3rver from "s3rver";

/** Serveur S3 local (s3rver) : protocole S3 réel (identifiant d'accès vérifié : S3RVER/S3RVER ; la signature SigV4 n'est pas recalculée par s3rver). */
export async function startFakeS3(bucket = "kbio-test") {
  const server = new S3rver({ port: 0, address: "127.0.0.1", silent: true, directory: mkdtempSync(path.join(tmpdir(), "kbio-s3-")), configureBuckets: [{ name: bucket }] });
  const { port } = (await server.run()) as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, bucket, close: () => server.close() as Promise<void> };
}
