import { describe, expect, it } from "vitest";
import { findRate, parseLooseNumber, roundMoney } from "./money";

describe("parseLooseNumber", () => {
  it.each([
    ["1 234,56", "1234.56"], ["1,234.56", "1234.56"], ["1.234,56 €", "1234.56"], ["12,5", "12.5"], ["(100)", "-100"], ["EUR 3000", "3000"],
  ])("%s → %s", (input, expected) => {
    expect(parseLooseNumber(input).value?.toString()).toBe(expected);
  });
  it("signale l'ambiguïté « 1,234 »", () => {
    expect(parseLooseNumber("1,234").ambiguous).toBe(true);
  });
  it("vide ou texte → null", () => {
    expect(parseLooseNumber("").value).toBeNull();
    expect(parseLooseNumber("n/a").value).toBeNull();
  });
});

describe("findRate", () => {
  const rates = [
    { base_currency: "EUR", quote_currency: "DJF", rate: "195", rate_date: "2026-11-01", source: "BCE" },
    { base_currency: "EUR", quote_currency: "DJF", rate: "196", rate_date: "2026-12-01", source: "BCE" },
    { base_currency: "USD", quote_currency: "EUR", rate: "0.9", rate_date: "2026-12-01", source: "manuel" },
  ];
  it("prend le taux le plus récent à la date", () => {
    expect(findRate(rates, "EUR", "DJF", "2026-11-15")!.rate.toString()).toBe("195");
    expect(findRate(rates, "EUR", "DJF", "2026-12-04")!.rate.toString()).toBe("196");
  });
  it("utilise l'inverse si nécessaire", () => {
    const r = findRate(rates, "EUR", "USD", "2026-12-04")!;
    expect(r.inverted).toBe(true);
    expect(r.rate.toDecimalPlaces(4).toString()).toBe("1.1111");
  });
  it("null si aucun taux (pas de conversion implicite)", () => {
    expect(findRate(rates, "EUR", "RWF", "2026-12-04")).toBeNull();
    expect(findRate(rates, "EUR", "DJF", "2026-01-01")).toBeNull();
  });
  it("arrondi selon la devise", () => {
    expect(roundMoney("1234.567", "EUR").toString()).toBe("1234.57");
    expect(roundMoney("1234.567", "DJF").toString()).toBe("1235");
  });
});
