import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, hashRecovery, hotp, newRecoveryCodes, newTotpSecret, otpauthUri, stepAt, verifyTotp } from "./totp";

describe("TOTP (RFC 6238)", () => {
  it("vecteurs de test RFC 6238 (SHA-1, 6 derniers chiffres)", () => {
    const key = Buffer.from("12345678901234567890");
    // RFC 6238 annexe B : T = 59 s → 94287082, T = 1111111109 → 07081804, T = 2000000000 → 69279037
    expect(hotp(key, stepAt(59_000))).toBe("287082");
    expect(hotp(key, stepAt(1_111_111_109_000))).toBe("081804");
    expect(hotp(key, stepAt(2_000_000_000_000))).toBe("279037");
  });
  it("base32 aller-retour", () => {
    const b = Buffer.from("12345678901234567890");
    expect(base32Encode(b)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });
  it("fenêtre ±1 pas, rejeu refusé, code invalide refusé", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    const t = 1_111_111_109_000;
    expect(verifyTotp(secret, "081804", t, null)).toBe(stepAt(t));
    expect(verifyTotp(secret, "081804", t + 30_000, null)).toBe(stepAt(t));
    expect(verifyTotp(secret, "081804", t + 90_000, null)).toBeNull();
    expect(verifyTotp(secret, "081804", t, stepAt(t))).toBeNull();
    expect(verifyTotp(secret, "12345", t, null)).toBeNull();
    expect(verifyTotp(secret, "081 804", t, null)).toBe(stepAt(t));
  });
  it("URI d'enrôlement et codes de secours", () => {
    expect(otpauthUri("K'BIO ONE", "a@exemple.test", "ABC")).toBe("otpauth://totp/K'BIO%20ONE%3Aa%40exemple.test?secret=ABC&issuer=K'BIO%20ONE&algorithm=SHA1&digits=6&period=30");
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
    expect(hashRecovery(codes[0]!.toUpperCase().replace("-", " "))).toBe(hashRecovery(codes[0]!));
  });
});

describe("obligation de double authentification par rôle", () => {
  it("MFA_REQUIRED_ROLES", async () => {
    const { mfaRequiredFor } = await import("./mfa-policy");
    expect(mfaRequiredFor("admin", "admin, direction,finance")).toBe(true);
    expect(mfaRequiredFor("finance", "admin, direction,finance")).toBe(true);
    expect(mfaRequiredFor("technicien", "admin,direction")).toBe(false);
    expect(mfaRequiredFor("admin", undefined)).toBe(false);
    expect(mfaRequiredFor("admin", "")).toBe(false);
  });
});
