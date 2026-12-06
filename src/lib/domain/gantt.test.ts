import { describe, expect, it } from "vitest";
import { ganttPos, ganttTicks, ganttWindow } from "./gantt";

describe("planning (échelle)", () => {
  it("fenêtre selon le zoom", () => {
    expect(ganttWindow("2026-12-06", "semaine")).toEqual({ from: "2026-11-22", to: "2027-02-14" });
  });
  it("position bornée et signalée hors fenêtre", () => {
    expect(ganttPos("2026-12-11", "2026-12-01", "2026-12-21").pct).toBe(50);
    expect(ganttPos("2025-05-30", "2026-12-01", "2026-12-21")).toEqual({ pct: 0, clipped: "before" });
    expect(ganttPos("2027-05-30", "2026-12-01", "2026-12-21")).toEqual({ pct: 100, clipped: "after" });
  });
  it("graduations : lundis, mois, trimestres", () => {
    expect(ganttTicks("2026-12-02", "2026-12-20", "semaine")).toEqual(["2026-12-07", "2026-12-14"]);
    expect(ganttTicks("2026-11-15", "2027-02-10", "mois")).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
    expect(ganttTicks("2026-11-15", "2027-08-10", "trimestre")).toEqual(["2027-01-01", "2027-04-01", "2027-07-01"]);
  });
});
