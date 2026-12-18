import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { loadClients, loadSiteChoices } from "../../src/lib/queries/clients";
import { asSystem, asUser, createFixture, sql, type Fixture } from "./helpers";

/** Annuaire › Clients (client → projets → sites) et destination groupée des lignes de commande. */
let f: Fixture;
const id = () => randomUUID();
const client = id(), other = id(), prjA = id(), prjB = id(), prjOther = id(), prjB2 = id();
const sA = id(), sB = id(), sOwn = id(), sOther = id(), sOrphan = id(), sTenantB = id(), clientB = id();
afterAll(async () => { await sql.end(); });

beforeAll(async () => {
  f = await createFixture();
  const code = (p: string) => `${p}-${randomUUID().slice(0, 6).toUpperCase()}`;
  await asSystem(async (tx) => {
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${client}, ${f.tenantA}, '[FICTIF] Client NOVAIR', '{fabricant,client}'),
      (${other}, ${f.tenantA}, '[FICTIF] Client Police', '{}')`;
    await tx`INSERT INTO sites (id, tenant_id, name, city, organization_id) VALUES
      (${sA}, ${f.tenantA}, '[FICTIF] Abudwak Hospital', 'Abudwak', NULL), (${sB}, ${f.tenantA}, '[FICTIF] Jowhar Hospital', 'Jowhar', NULL),
      (${sOwn}, ${f.tenantA}, '[FICTIF] Siège client', 'Roissy', ${client}), (${sOther}, ${f.tenantA}, '[FICTIF] Hôpital de Police', 'Djibouti', NULL),
      (${sOrphan}, ${f.tenantA}, '[FICTIF] Site isolé', NULL, NULL)`;
    for (const [pid, c, org] of [[prjA, "SOMA", client], [prjB, "SOMB", client], [prjOther, "HPN", other], [prjB2, "EMPTY", client]] as const) {
      await tx`INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, project_type, currency, client_org_id)
        VALUES (${pid}, ${f.tenantA}, ${code(c)}, ${"[FICTIF] " + c}, ${f.entityA}, 'oxygene', 'EUR', ${org})`;
    }
    await tx`INSERT INTO project_sites (tenant_id, project_id, site_id) VALUES (${f.tenantA}, ${prjA}, ${sA}), (${f.tenantA}, ${prjB}, ${sB}), (${f.tenantA}, ${prjOther}, ${sOther})`;
    await tx`INSERT INTO organizations (id, tenant_id, name, kinds) VALUES (${clientB}, ${f.tenantB}, '[FICTIF] Client autre espace', '{client}')`;
    await tx`INSERT INTO sites (id, tenant_id, name, organization_id) VALUES (${sTenantB}, ${f.tenantB}, '[FICTIF] Site autre espace', ${clientB})`;
  });
});

describe("clients → projets → sites", () => {
  it("un client porte plusieurs projets, chacun avec ses sites ; sites propres et sites isolés listés à part", async () => {
    const { clients, orphanSites } = await asUser(f.users.adminA, f.tenantA, (tx) => loadClients(tx));
    const c = clients.find((x) => x.id === client)!;
    expect(c.projects.map((p) => p.id).sort()).toEqual([prjA, prjB, prjB2].sort());
    expect(c.projects.find((p) => p.id === prjA)!.sites.map((s) => s.id)).toEqual([sA]);
    expect(c.projects.find((p) => p.id === prjB2)!.sites).toEqual([]);
    expect(c.ownSites.map((s) => s.id)).toEqual([sOwn]);
    expect(c.siteCount).toBe(3);
    // Désigné client d'un projet sans le type « client » : présent, signalé
    const o = clients.find((x) => x.id === other)!;
    expect(o.isClientKind).toBe(false);
    expect(orphanSites.map((s) => s.id)).toContain(sOrphan);
    expect(orphanSites.map((s) => s.id)).not.toContain(sA);
    // Isolation : rien de l'autre espace
    expect(clients.some((x) => x.id === clientB)).toBe(false);
  });

  it("destination : sites du projet d'abord, puis du client, puis le reste groupé par client", async () => {
    const r = await asUser(f.users.adminA, f.tenantA, (tx) => loadSiteChoices(tx, prjA));
    const g = (sid: string) => r.choices.find((c) => c.value === sid);
    expect(r.projectHasSites).toBe(true);
    expect(g(sA)!.group).toBe("project");
    expect(g(sB)!.group).toBe("client");      // site d'un autre projet du même client
    expect(g(sOwn)!.group).toBe("client");    // site appartenant au client
    expect(g(sOther)!.group).toBe("other");
    expect(g(sOther)!.groupLabel).toBe("[FICTIF] Client Police");
    expect(g(sOrphan)!.groupLabel).toBe("");
    expect(g(sTenantB)).toBeUndefined();
    const order = r.choices.map((c) => c.group);
    expect(order.indexOf("project")).toBeLessThan(order.indexOf("client"));
    expect(order.lastIndexOf("client")).toBeLessThan(order.indexOf("other"));

    const empty = await asUser(f.users.adminA, f.tenantA, (tx) => loadSiteChoices(tx, prjB2));
    expect(empty.projectHasSites).toBe(false);
    expect(empty.clientName).toBe("[FICTIF] Client NOVAIR");
  });
});
