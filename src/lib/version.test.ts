import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ withSystem: vi.fn() }));
const { deployedCommit, expectedMigration } = await import("./version");

describe("audit 2026-12 : version en service", () => {
  afterEach(() => { delete process.env.APP_COMMIT; });
  it("commit déployé : SHA hexadécimal uniquement, sinon inconnu", () => {
    process.env.APP_COMMIT = "82FD1FC0A1B2";
    expect(deployedCommit()).toBe("82fd1fc0a1b2");
    process.env.APP_COMMIT = "unknown";
    expect(deployedCommit()).toBeNull();
    delete process.env.APP_COMMIT;
    expect(deployedCommit()).toBeNull();
  });
  it("dernière migration livrée : fichier montant le plus récent, fichiers .down ignorés", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kbio-mig-"));
    for (const f of ["0001_a.sql", "0002_b.sql", "0002_b.down.sql", "0003_c.down.sql", "README.md"]) writeFileSync(path.join(dir, f), "");
    expect(await expectedMigration(dir)).toBe("0002_b.sql");
  });
});
