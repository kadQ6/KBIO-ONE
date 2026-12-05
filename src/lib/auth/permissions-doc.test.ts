import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { permissionsTable } from "./permissions-doc";

describe("docs/PERMISSIONS.md", () => {
  it("la matrice documentée est identique à CAPABILITIES", () => {
    const md = readFileSync("docs/PERMISSIONS.md", "utf8");
    const block = md.split("<!-- matrice:début")[1]!.split("-->")[1]!.split("<!-- matrice:fin")[0]!.trim();
    expect(block).toBe(permissionsTable());
  });
});
