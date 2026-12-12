import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { decryptSecret, encryptSecret } from "./crypto";

describe("chiffrement des secrets", () => {
  const key = randomBytes(32);
  it("aller-retour, IV aléatoire", () => {
    const a = encryptSecret("mot-de-passe-é", key), b = encryptSecret("mot-de-passe-é", key);
    expect(a).not.toBe(b);
    expect(a).not.toContain("mot-de-passe");
    expect(decryptSecret(a, key)).toBe("mot-de-passe-é");
  });
  it("refuse un secret altéré ou une autre clé", () => {
    const a = encryptSecret("x", key);
    // Altération certaine : bit inversé dans le chiffré (le remplacer par une valeur fixe l'égalait 1 fois sur 256)
    const parts = a.split(".");
    const data = Buffer.from(parts[3]!, "base64"); data[0]! ^= 0x01; parts[3] = data.toString("base64");
    expect(() => decryptSecret(parts.join("."), key)).toThrow();
    expect(() => decryptSecret(a, randomBytes(32))).toThrow();
  });
  it("refuse sans clé", () => {
    expect(() => encryptSecret("x", null)).toThrow(/CONNECTOR_SECRET_KEY/);
  });
});
