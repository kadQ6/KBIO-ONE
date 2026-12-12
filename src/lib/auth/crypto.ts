import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;

/** Format : scrypt$N$r$p$saltB64$hashB64 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize("NFKC"), salt, KEYLEN, PARAMS);
  return ["scrypt", PARAMS.N, PARAMS.r, PARAMS.p, salt.toString("base64"), key.toString("base64")].join("$");
}

/** Empreinte factice : un compte inconnu coûte le même calcul qu'un compte existant (pas d'énumération par le temps de réponse). */
const DUMMY_SALT = Buffer.alloc(16);

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const parts = (stored ?? "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    await scrypt(password.normalize("NFKC"), DUMMY_SALT, KEYLEN, PARAMS);
    return false;
  }
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, "base64");
  const key = await scrypt(password.normalize("NFKC"), Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: PARAMS.maxmem,
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Politique minimale : 12 caractères, au moins une lettre et un chiffre. */
export function passwordPolicyError(password: string): string | null {
  if (password.length < 12) return "password.tooShort";
  if (password.length > 200) return "password.tooLong";
  if (!/[A-Za-zÀ-ÿ]/.test(password) || !/\d/.test(password)) return "password.weak";
  return null;
}

/** Verrouillage progressif : 5 échecs sur 15 min bloquent la connexion. */
export function isLockedOut(recentFailures: number): boolean {
  return recentFailures >= 5;
}
