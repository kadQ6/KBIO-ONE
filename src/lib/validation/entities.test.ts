import { describe, expect, it } from "vitest";
import { LegalEntitySchema } from "./entities";

describe("LegalEntitySchema", () => {
  it("normalise codes pays/devise en majuscules", () => {
    const r = LegalEntitySchema.parse({ code: "kfr", name: "K'BIO France", country: "fr", currency: "eur" });
    expect(r).toMatchObject({ code: "KFR", country: "FR", currency: "EUR", tax_id: null });
  });
  it("rejette une devise invalide", () => {
    expect(LegalEntitySchema.safeParse({ code: "KFR", name: "x", country: "FR", currency: "EURO" }).success).toBe(false);
  });
});
