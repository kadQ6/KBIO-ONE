import { describe, expect, it } from "vitest";
import { generateToken, hashPassword, hashToken, isLockedOut, passwordPolicyError, verifyPassword } from "./crypto";

describe("auth crypto", () => {
  it("hache et vérifie un mot de passe", async () => {
    const h = await hashPassword("Motdepasse2026!");
    expect(h.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("Motdepasse2026!", h)).toBe(true);
    expect(await verifyPassword("mauvais", h)).toBe(false);
  });
  it("refuse un hash absent ou malformé", async () => {
    expect(await verifyPassword("x", null)).toBe(false);
    expect(await verifyPassword("x", "md5$abc")).toBe(false);
  });
  it("génère des jetons uniques et hachés", () => {
    const a = generateToken();
    expect(a).not.toBe(generateToken());
    expect(hashToken(a)).toHaveLength(64);
    expect(hashToken(a)).toBe(hashToken(a));
  });
  it("applique la politique de mot de passe", () => {
    expect(passwordPolicyError("court1")).toBe("password.tooShort");
    expect(passwordPolicyError("aaaaaaaaaaaaaa")).toBe("password.weak");
    expect(passwordPolicyError("unmotdepasse12")).toBeNull();
  });
  it("verrouille après 5 échecs", () => {
    expect(isLockedOut(4)).toBe(false);
    expect(isLockedOut(5)).toBe(true);
  });
});
