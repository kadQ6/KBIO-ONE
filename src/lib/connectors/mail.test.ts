import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { assertPublicHost, isPrivateAddress } = await import("./mail");

describe("messagerie : serveurs non publics refusés", () => {
  it("adresses internes, boucle locale, métadonnées cloud, IPv6 privées", () => {
    for (const ip of ["10.1.2.3", "172.18.0.2", "192.168.1.10", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "185.199.108.153", "2a00:1450:4007::1"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("hôte local refusé hors mode test", async () => {
    delete process.env.MAIL_ALLOW_INSECURE_LOCALHOST;
    await expect(assertPublicHost("localhost")).rejects.toThrow(/non publique/);
    await expect(assertPublicHost("127.0.0.1")).rejects.toThrow(/non publique/);
  });
});
