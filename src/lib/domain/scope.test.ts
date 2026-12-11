import { describe, expect, it } from "vitest";
import { parseScope, periodStart, scoped, serializeScope } from "./scope";

const T = "11111111-1111-4111-8111-111111111111";
const E = "22222222-2222-4222-8222-222222222222";

describe("périmètre global", () => {
  it("cookie : aller-retour, autre espace ou valeur invalide ignorés", () => {
    const raw = serializeScope({ entity: E, country: "FR", period: "90j" }, T);
    expect(parseScope(raw, T)).toEqual({ entity: E, country: "FR", period: "90j" });
    expect(parseScope(raw, "33333333-3333-4333-8333-333333333333")).toEqual({});
    expect(parseScope(JSON.stringify({ t: T, entity: "x'; drop", country: "fr", period: "5ans" }), T)).toEqual({});
    expect(parseScope("{oops", T)).toEqual({});
  });

  it("l'URL l'emporte, même vide (= tous) ; sinon valeur du périmètre signalée", () => {
    const s = { entity: E, country: "DJ" } as const;
    expect(scoped({}, s, "entity")).toEqual({ value: E, fromScope: true });
    expect(scoped({ entity: "" }, s, "entity")).toEqual({ value: null, fromScope: false });
    expect(scoped({ country: "FR" }, s, "country")).toEqual({ value: "FR", fromScope: false });
    expect(scoped({}, s, "project")).toEqual({ value: null, fromScope: false });
    expect(scoped({ periode: "30j" }, s, "period")).toEqual({ value: "30j", fromScope: false });
  });

  it("début de période", () => {
    expect(periodStart("30j", "2026-03-15")).toBe("2026-02-13");
    expect(periodStart("90j", "2026-03-15")).toBe("2025-12-15");
    expect(periodStart("12m", "2026-03-15")).toBe("2025-03-15");
    expect(periodStart("annee", "2026-03-15")).toBe("2026-01-01");
    expect(periodStart(null, "2026-03-15")).toBeNull();
  });
});
