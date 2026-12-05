import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startFakeS3 } from "../fake-s3";

vi.mock("server-only", () => ({}));
const st = await import("../../src/lib/storage");
let s3: Awaited<ReturnType<typeof startFakeS3>>;
const tenant = randomUUID();
const raw = (url: string) => new S3Client({ region: "auto", endpoint: url, forcePathStyle: true, credentials: { accessKeyId: "S3RVER", secretAccessKey: "S3RVER" } });

function useS3(over: Record<string, string> = {}) {
  Object.assign(process.env, { STORAGE_DRIVER: "s3", S3_BUCKET: s3.bucket, S3_ENDPOINT: s3.url, S3_REGION: "auto", S3_FORCE_PATH_STYLE: "1",
    S3_ACCESS_KEY_ID: "S3RVER", S3_SECRET_ACCESS_KEY: "S3RVER", S3_PREFIX: "", ...over });
  st.resetStorageForTests();
}

beforeAll(async () => { s3 = await startFakeS3(); });
afterAll(async () => { await s3.close(); delete process.env.STORAGE_DRIVER; st.resetStorageForTests(); });
beforeEach(() => useS3());

describe("stockage S3", () => {
  it("écriture adressée par contenu, relecture identique, préfixe respecté", async () => {
    const buf = Buffer.from(`%PDF-1.4 [FICTIF] ${randomUUID()}`);
    const { key, hash } = await st.putObject(tenant, buf);
    expect(key).toBe(`${tenant}/${hash}`);
    expect((await st.getObject(key)).equals(buf)).toBe(true);
    await st.putObject(tenant, buf); // idempotent
    useS3({ S3_PREFIX: "kbio/prod" });
    const k2 = (await st.putObject(tenant, buf)).key;
    const r = await raw(s3.url).send(new (await import("@aws-sdk/client-s3")).GetObjectCommand({ Bucket: s3.bucket, Key: `kbio/prod/${k2}` }));
    expect(Buffer.from(await r.Body!.transformToByteArray()).equals(buf)).toBe(true);
  });

  it("fichier altéré dans le bucket : lecture refusée", async () => {
    const { key } = await st.putObject(tenant, Buffer.from(`original ${randomUUID()}`));
    await raw(s3.url).send(new PutObjectCommand({ Bucket: s3.bucket, Key: key, Body: Buffer.from("altéré") }));
    await expect(st.getObject(key)).rejects.toThrow(/Intégrité/);
  });

  it("santé : bucket accessible ; identifiant inconnu ou bucket absent → en erreur ; configuration incomplète refusée", async () => {
    expect(await st.checkStorage()).toEqual({ driver: "s3", ok: true });
    useS3({ S3_ACCESS_KEY_ID: "INCONNU" }); // s3rver vérifie l'identifiant, pas la signature SigV4
    expect(await st.checkStorage()).toEqual({ driver: "s3", ok: false });
    await expect(st.putObject(tenant, Buffer.from("x"))).rejects.toThrow();
    useS3({ S3_BUCKET: "inexistant" });
    expect((await st.checkStorage()).ok).toBe(false);
    useS3({ S3_ACCESS_KEY_ID: "" });
    await expect(st.putObject(tenant, Buffer.from("x"))).rejects.toThrow(/requis/);
    process.env.STORAGE_DRIVER = "ftp";
    expect(() => st.storageDriver()).toThrow(/inconnu/);
  });

  it("clé invalide refusée avant tout accès", async () => {
    await expect(st.getObject("../../etc/passwd")).rejects.toThrow(/clé invalide/);
    await expect(st.putObject("pas-un-tenant", Buffer.from("x"))).rejects.toThrow(/tenant/);
  });
});

describe("stockage local", () => {
  it("même contrat (écriture, relecture, intégrité)", async () => {
    process.env.STORAGE_DRIVER = "local"; process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "kbio-local-"));
    const buf = Buffer.from(`local ${randomUUID()}`);
    const { key } = await st.putObject(tenant, buf);
    expect((await st.getObject(key)).equals(buf)).toBe(true);
    expect(await st.checkStorage()).toEqual({ driver: "local", ok: true });
  });
});
