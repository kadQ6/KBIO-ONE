import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Stockage privé des fichiers originaux. Adaptateur local (dev/test) ; un adaptateur S3/Supabase Storage
 * pourra le remplacer en conservant la même interface (clé = tenant/sha256).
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
  const file = path.join(root(), key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, buf, { flag: "w" });
  return { key, hash };
}

export async function getObject(key: string): Promise<Buffer> {
  if (!/^[0-9a-f-]{36}\/[0-9a-f]{64}$/.test(key)) throw new Error("clé invalide");
  return readFile(path.join(root(), key));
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
