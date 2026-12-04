import { describe, expect, it } from "vitest";
import { toPrefixQuery } from "./search";

describe("toPrefixQuery", () => {
  it("normalise accents et ponctuation, neutralise les opérateurs", () => {
    expect(toPrefixQuery("Hôpital  général!")).toBe("hopital:* & general:*");
    expect(toPrefixQuery("a|b & !c")).toBe("a:* & b:* & c:*");
    expect(toPrefixQuery("  ")).toBeNull();
  });
});
