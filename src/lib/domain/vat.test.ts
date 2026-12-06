import { describe, expect, it } from "vitest";
import { vatIsLate, vatLateFrom } from "./finance";

describe("TVA récupérable", () => {
  it("date limite = date de facture + 1 mois, ramenée à la fin de mois", () => {
    expect(vatLateFrom("2026-06-15")).toBe("2026-07-15");
    expect(vatLateFrom("2026-01-31")).toBe("2026-02-28");
    expect(vatLateFrom("2026-12-10")).toBe("2027-01-10");
  });
  it("en retard après la date limite, sauf récupérée ou non récupérable", () => {
    expect(vatIsLate("2026-06-15", "a_recuperer", "2026-07-15")).toBe(false);
    expect(vatIsLate("2026-06-15", "a_recuperer", "2026-07-16")).toBe(true);
    expect(vatIsLate("2026-06-15", "declaree", "2026-08-01")).toBe(true);
    expect(vatIsLate("2026-06-15", "recuperee", "2027-01-01")).toBe(false);
    expect(vatIsLate("2026-06-15", "non_recuperable", "2027-01-01")).toBe(false);
  });
});
