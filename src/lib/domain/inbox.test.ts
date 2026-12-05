import { describe, expect, it } from "vitest";
import { detectLinkProvider, domainOf, emailOf, parseAddressList, replySubject, suggest, type SuggestRefs } from "./inbox";

const refs: SuggestRefs = {
  projects: [
    { id: "p1", code: "DEMO-DJ-2026-001", title: "Bloc", client_org_id: "o1", active: true },
    { id: "p2", code: "DEMO-FR-2026-002", title: "Imagerie", client_org_id: "o1", active: true },
    { id: "p3", code: "DEMO-RW-2025-001", title: "Ancien", client_org_id: "o2", active: false },
  ],
  organizations: [{ id: "o1", name: "Hôpital", website: "https://www.hopital-demo.test", email: null }, { id: "o2", name: "Gmail", website: "gmail.com", email: null }],
  contacts: [{ id: "c1", email: "dr.x@hopital-demo.test", organization_id: "o1", name: "Dr X" }],
  equipment: [{ id: "e1", code: "EQ-000042", serial_number: "SN-ABCDE", project_ids: ["p2"] }],
};

describe("K'Inbox — suggestions", () => {
  it("code projet dans l'objet : confiance haute", () => {
    const s = suggest({ subject: "PV livraison DEMO-DJ-2026-001", sender: "x@ailleurs.test" }, refs);
    expect(s.projects[0]).toMatchObject({ id: "p1", reasons: [{ kind: "code" }] });
    expect(s.confidence).toBe("haute");
  });
  it("ne confond pas un code inclus dans un autre", () => {
    expect(suggest({ subject: "XDEMO-DJ-2026-0011" }, refs).projects).toHaveLength(0);
  });
  it("équipement par n° de série → projet lié", () => {
    const s = suggest({ body: "Panne sur l'appareil SN-ABCDE", filenames: [] }, refs);
    expect(s.equipment_ids).toEqual(["e1"]);
    expect(s.projects[0]).toMatchObject({ id: "p2", score: 50 });
    expect(s.confidence).toBe("moyenne");
  });
  it("contact connu : organisation, projets actifs du client, égalité = faible", () => {
    const s = suggest({ subject: "Bonjour", sender: "Dr X <Dr.X@hopital-demo.test>" }, refs);
    expect(s.contact_id).toBe("c1");
    expect(s.organization_id).toBe("o1");
    expect(s.projects.map((p) => p.id).sort()).toEqual(["p1", "p2"]);
    expect(s.confidence).toBe("faible");
  });
  it("domaine d'organisation, jamais un domaine grand public", () => {
    expect(suggest({ sender: "inconnu@hopital-demo.test" }, refs).organization_id).toBe("o1");
    expect(suggest({ sender: "quelquun@gmail.com" }, refs).organization_id).toBeNull();
    expect(suggest({ subject: "rien" }, refs).confidence).toBe("aucune");
  });
  it("utilitaires d'adresses, liens et objet", () => {
    expect(emailOf("\"A, B\" <A@B.test>")).toBe("a@b.test");
    expect(domainOf("https://www.x.test/a")).toBe("x.test");
    expect(parseAddressList("a@b.test; A@b.test, faux, C <c@d.test>")).toEqual({ valid: ["a@b.test", "c@d.test"], invalid: ["faux"] });
    expect(detectLinkProvider("https://drive.google.com/drive/folders/x")).toBe("drive");
    expect(detectLinkProvider("https://app.asana.com/0/1/2")).toBe("asana");
    expect(detectLinkProvider("https://calendar.google.com/calendar/event?eid=x")).toBe("calendar");
    expect(replySubject("RE: Devis")).toBe("RE: Devis");
    expect(replySubject("Devis")).toBe("Re: Devis");
  });
});
