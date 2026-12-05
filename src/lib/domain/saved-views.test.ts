import { describe, expect, it } from "vitest";
import { normalizeViewQuery } from "./saved-views";

describe("normalizeViewQuery", () => {
  it("retire pagination, remise à zéro, valeurs vides et clés invalides ; trie", () => {
    expect(normalizeViewQuery("?status=en_cours&page=3&reset=1&q=&entity=x&Bad-Key=1")).toBe("entity=x&status=en_cours");
  });
  it("borne la longueur", () => {
    expect(normalizeViewQuery(`q=${"a".repeat(5000)}`).length).toBeLessThanOrEqual(1000);
  });
});
