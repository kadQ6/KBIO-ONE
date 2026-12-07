import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, createFixture, sql, type Fixture } from "./helpers";
import { RECORD_DEFS } from "../../src/lib/records/defs";

let f: Fixture;
afterAll(async () => { await sql.end(); });
beforeAll(async () => { f = await createFixture(); });

const insert = (code: string) => asSystem((tx) => tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency)
  VALUES (${randomUUID()}, ${f.tenantA}, ${code}, '[FICTIF] Code libre', ${f.entityA}, 'installation', 'EUR')`);

describe("code projet libre", () => {
  it("accepte casse, espaces et accents ; refuse vide, > 100 caractères et doublon", async () => {
    const code = `Novair - Som ${randomUUID().slice(0, 4)} é`;
    await insert(code);
    await expect(insert(code)).rejects.toThrow(/duplicate|unique/i);
    await expect(insert("   ")).rejects.toThrow(/projects_code_check/);
    await expect(insert("x".repeat(101))).rejects.toThrow(/projects_code_check/);
  });

  it("validation du formulaire : forme conservée telle quelle", () => {
    const s = RECORD_DEFS.project.schema;
    const r = s.safeParse({ code: "  Novair - Som  ", title: "t", legal_entity_id: randomUUID(), project_type: "installation" });
    expect(r.success && r.data.code).toBe("Novair - Som");
    expect(s.safeParse({ code: "x".repeat(101), title: "t", legal_entity_id: randomUUID(), project_type: "installation" }).success).toBe(false);
  });
});
