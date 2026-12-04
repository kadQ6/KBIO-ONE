import { describe, expect, it } from "vitest";
import { can, isRole } from "./permissions";

describe("permissions", () => {
  it("le technicien n'accède pas aux finances", () => {
    expect(can("technicien", "finance.view")).toBe(false);
    expect(can("technicien", "field.use")).toBe(true);
  });
  it("seul l'admin gère les membres", () => {
    expect(can("admin", "members.manage")).toBe(true);
    expect(can("direction", "members.manage")).toBe(false);
  });
  it("aucun droit sans rôle", () => {
    expect(can(null, "projects.view")).toBe(false);
  });
  it("valide les rôles", () => {
    expect(isRole("finance")).toBe(true);
    expect(isRole("superuser")).toBe(false);
  });
});
