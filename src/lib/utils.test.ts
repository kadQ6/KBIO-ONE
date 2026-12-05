import { describe, expect, it } from "vitest";
import { isoDay } from "./utils";

describe("isoDay", () => {
  it("date de la base (minuit UTC) et chaîne ISO", () => {
    expect(isoDay(new Date("2026-12-05"))).toBe("2026-12-05");
    expect(isoDay("2026-12-05T10:00:00Z")).toBe("2026-12-05");
    expect(isoDay(null)).toBe("");
  });
});
