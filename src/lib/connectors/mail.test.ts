import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { classify, HOSTINGER_DEFAULTS, mailConfigSchema } = await import("./mail");

describe("connecteur messagerie — configuration et erreurs", () => {
  const base = { username: "a@b.test", from_address: "a@b.test", imap_host: "IMAP.Hostinger.com", imap_port: "993", smtp_host: "smtp.hostinger.com", smtp_port: "465" };
  it("cases à cocher absentes = TLS désactivé ; valeurs par défaut", () => {
    const c = mailConfigSchema.parse(base);
    expect(c).toMatchObject({ imap_host: "imap.hostinger.com", imap_port: 993, imap_tls: false, smtp_tls: false, folder: "INBOX", since_days: 14, filter: "contacts" });
    expect(mailConfigSchema.parse({ ...base, imap_tls: "true", smtp_tls: "on" })).toMatchObject({ imap_tls: true, smtp_tls: true });
    expect(mailConfigSchema.parse({ ...HOSTINGER_DEFAULTS, username: "a@b.test", from_address: "a@b.test" })).toMatchObject({ imap_tls: true, smtp_tls: true });
  });
  it("refuse hôte ou port invalides", () => {
    expect(mailConfigSchema.safeParse({ ...base, imap_host: "imap.x.test/evil" }).success).toBe(false);
    expect(mailConfigSchema.safeParse({ ...base, smtp_port: "70000" }).success).toBe(false);
    expect(mailConfigSchema.safeParse({ ...base, since_days: "365" }).success).toBe(false);
  });
  it("classe les erreurs (seul le réseau est réessayé)", () => {
    expect(classify({ authenticationFailed: true, message: "x" }).kind).toBe("auth");
    expect(classify({ code: "EAUTH", message: "535 bad" }).kind).toBe("auth");
    expect(classify({ code: "ECONNREFUSED", message: "connect" })).toMatchObject({ kind: "network", transient: true });
    expect(classify({ code: "DEPTH_ZERO_SELF_SIGNED_CERT", message: "self signed certificate" })).toMatchObject({ kind: "tls", transient: false });
    expect(classify({ message: "Mailbox doesn't exist: X" }).kind).toBe("folder");
  });
});
