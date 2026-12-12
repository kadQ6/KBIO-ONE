import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { MAX_SHEET_ROWS, readSpreadsheet, writeWorkbook } = await import("./spreadsheet");

describe("lecture de tableurs : jamais de troncature silencieuse", () => {
  it("CSV et XLSX à la limite : toutes les lignes lues ; au-delà : refus explicite", async () => {
    const csv = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => `l${i};x`).join("\n"), "utf8");
    expect((await readSpreadsheet("csv", csv(MAX_SHEET_ROWS)))[0]!.rows).toHaveLength(MAX_SHEET_ROWS);
    await expect(readSpreadsheet("csv", csv(MAX_SHEET_ROWS + 1))).rejects.toMatchObject({ code: "SPREADSHEET_TOO_LARGE" });
    const xlsx = async (n: number) => writeWorkbook([{ name: "S", header: ["a"], rows: Array.from({ length: n - 1 }, (_, i) => [i]) }]);
    expect((await readSpreadsheet("xlsx", await xlsx(MAX_SHEET_ROWS)))[0]!.rows).toHaveLength(MAX_SHEET_ROWS);
    await expect(readSpreadsheet("xlsx", await xlsx(MAX_SHEET_ROWS + 1))).rejects.toMatchObject({ code: "SPREADSHEET_TOO_LARGE" });
  }, 60_000);
});
