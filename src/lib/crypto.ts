import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Chiffrement des secrets de connecteurs : AES-256-GCM, clé serveur `CONNECTOR_SECRET_KEY` (32 octets en base64). */
const PREFIX = "v1";

export function secretKey(): Buffer | null {
  const raw = process.env.CONNECTOR_SECRET_KEY;
  if (!raw) return null;
  const k = Buffer.from(raw, "base64");
  return k.length === 32 ? k : null;
}

export function encryptSecret(plain: string, key = secretKey()): string {
  if (!key) throw new Error("CONNECTOR_SECRET_KEY absente ou invalide");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [PREFIX, iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
}

export function decryptSecret(token: string, key = secretKey()): string {
  if (!key) throw new Error("CONNECTOR_SECRET_KEY absente ou invalide");
  const [v, iv, tag, data] = token.split(".");
  if (v !== PREFIX || !iv || !tag || !data) throw new Error("secret illisible");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}
