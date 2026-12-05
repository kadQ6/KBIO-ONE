import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client, type PutObjectCommandInput } from "@aws-sdk/client-s3";

/**
 * Stockage privé des fichiers originaux, adressé par contenu (clé = tenant/sha256).
 * Pilotes : `local` (dev/test, `STORAGE_DIR`) ou `s3` (AWS S3 ou compatible : R2, Scaleway, OVH, MinIO…).
 * Les fichiers ne sont jamais servis directement par le stockage : téléchargement via l'application, sous RLS.
 * Intégrité vérifiée à chaque lecture (SHA-256 recalculé = clé).
 */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ALLOWED_TYPES: Record<string, string[]> = {
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  csv: ["text/csv", "application/vnd.ms-excel", "text/plain"],
  pdf: ["application/pdf"],
};

function root(): string {
  return path.resolve(process.env.STORAGE_DIR ?? "storage");
}

export type StorageDriver = "local" | "s3";
export function storageDriver(): StorageDriver {
  const d = (process.env.STORAGE_DRIVER ?? "local").toLowerCase();
  if (d !== "local" && d !== "s3") throw new Error(`STORAGE_DRIVER inconnu : ${d}`);
  return d;
}

let s3cache: { client: S3Client; bucket: string; prefix: string; sse?: string } | null = null;
/** Configuration S3 lue dans l'environnement (jamais journalisée). */
export function s3(): { client: S3Client; bucket: string; prefix: string; sse?: string } {
  if (s3cache) return s3cache;
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID, secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  if (!bucket || !accessKeyId || !secretAccessKey) throw new Error("Stockage S3 : S3_BUCKET, S3_ACCESS_KEY_ID et S3_SECRET_ACCESS_KEY requis");
  const prefix = (process.env.S3_PREFIX ?? "").replace(/^\/+|\/+$/g, "");
  if (prefix && !/^[A-Za-z0-9._/-]{1,100}$/.test(prefix)) throw new Error("S3_PREFIX invalide");
  const client = new S3Client({
    region: process.env.S3_REGION || "auto",
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "1",
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 3,
    // Sommes de contrôle seulement si requises : compatibilité avec les fournisseurs S3 tiers
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
  });
  s3cache = { client, bucket, prefix: prefix ? `${prefix}/` : "", sse: process.env.S3_SSE || undefined };
  return s3cache;
}
/** Tests uniquement : oublie le client S3 mis en cache (changement d'environnement). */
export function resetStorageForTests() { s3cache = null; }

const KEY_RE = /^[0-9a-f-]{36}\/[0-9a-f]{64}$/;

async function writeRaw(key: string, buf: Buffer): Promise<void> {
  if (storageDriver() === "local") {
    const file = path.join(root(), key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buf, { flag: "w" });
    return;
  }
  const { client, bucket, prefix, sse } = s3();
  const input: PutObjectCommandInput = { Bucket: bucket, Key: prefix + key, Body: buf, ContentType: "application/octet-stream",
    ContentMD5: createHash("md5").update(buf).digest("base64") };
  if (sse) input.ServerSideEncryption = sse as PutObjectCommandInput["ServerSideEncryption"];
  await client.send(new PutObjectCommand(input));
}

async function readRaw(key: string): Promise<Buffer> {
  if (storageDriver() === "local") return readFile(path.join(root(), key));
  const { client, bucket, prefix } = s3();
  const r = await client.send(new GetObjectCommand({ Bucket: bucket, Key: prefix + key }));
  if (!r.Body) throw new Error("objet vide");
  return Buffer.from(await r.Body.transformToByteArray());
}

/** Vérification de disponibilité (santé) : accès au dossier local ou au bucket. */
export async function checkStorage(): Promise<{ driver: StorageDriver; ok: boolean }> {
  const driver = storageDriver();
  try {
    if (driver === "local") await mkdir(root(), { recursive: true });
    else { const { client, bucket } = s3(); await client.send(new HeadBucketCommand({ Bucket: bucket })); }
    return { driver, ok: true };
  } catch { return { driver, ok: false }; }
}

export function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** Vérifie extension + signature binaire (pas seulement le type MIME déclaré). */
export function detectKind(filename: string, buf: Buffer): "xlsx" | "csv" | "pdf" | null {
  const ext = path.extname(filename).toLowerCase().slice(1);
  if (ext === "xlsx" && buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return "xlsx";
  if (ext === "pdf" && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (ext === "csv" && !buf.subarray(0, 4096).includes(0)) return "csv";
  return null;
}

export async function putObject(tenantId: string, buf: Buffer): Promise<{ key: string; hash: string }> {
  const hash = sha256(buf);
  if (!/^[0-9a-f-]{36}$/.test(tenantId)) throw new Error("tenant invalide");
  const key = `${tenantId}/${hash}`;
  await writeRaw(key, buf);
  return { key, hash };
}

export async function getObject(key: string): Promise<Buffer> {
  if (!KEY_RE.test(key)) throw new Error("clé invalide");
  const buf = await readRaw(key);
  if (sha256(buf) !== key.slice(37)) throw new Error("Intégrité du fichier stocké non vérifiée");
  return buf;
}

/** Photos : JPEG / PNG / WebP vérifiés par signature binaire (10 Mo max). */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export function detectImage(buf: Buffer): { ext: "jpg" | "png" | "webp"; mime: string } | null {
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { ext: "jpg", mime: "image/jpeg" };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", mime: "image/png" };
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

/** K'Inbox / pièces jointes : types acceptés, vérifiés par extension + signature. Les autres sont ignorés. */
export function detectInboxKind(filename: string, buf: Buffer): { ext: string; mime: string } | null {
  const ext = path.extname(filename).toLowerCase().slice(1);
  const zip = buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  const text = !buf.subarray(0, 8192).includes(0);
  if (ext === "pdf" && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { ext, mime: "application/pdf" };
  if (ext === "xlsx" && zip) return { ext, mime: ALLOWED_TYPES.xlsx![0]! };
  if (ext === "docx" && zip) return { ext, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  if (ext === "csv" && text) return { ext, mime: "text/csv" };
  if (ext === "txt" && text) return { ext, mime: "text/plain" };
  if (ext === "eml" && text && /^[\x21-\x39\x3b-\x7e]+:/m.test(buf.subarray(0, 4096).toString("latin1"))) return { ext, mime: "message/rfc822" };
  const img = detectImage(buf);
  if (img && ["jpg", "jpeg", "png", "webp"].includes(ext)) return { ext: img.ext, mime: img.mime };
  return null;
}
