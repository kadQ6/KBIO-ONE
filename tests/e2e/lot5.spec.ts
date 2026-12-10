import net from "node:net";
import { ImapFlow } from "imapflow";
import { SMTPServer } from "smtp-server";
import { expect, test } from "@playwright/test";
import { login, uniq } from "./helpers";

const PROJECT = "DEMO-DJ-2026-001";
const IMAP_PORT = Number(process.env.MAIL_TEST_IMAP_PORT ?? 1143), SMTP_PORT = 2526;
const USER = "cdp-test@exemple.test", PASS = "Test-imap-2026";

test.describe("recette 5 — K'Inbox et messagerie (lot 5)", () => {
  test("fichier → suggestion → validation → document du projet avec original ; ré-import sans doublon", async ({ page }) => {
    const id = uniq();
    const pdf = Buffer.from(`%PDF-1.4\n% [FICTIF] bon de livraison ${id}\n%%EOF\n`);
    const name = `BL ${PROJECT} ${id}.pdf`;
    await login(page, "cdp@exemple.test");
    await page.goto("/inbox");
    await page.getByRole("button", { name: "Importer dans l'Inbox" }).click();
    await page.locator("dialog[open] input[name=files]").setInputFiles({ name, mimeType: "application/pdf", buffer: pdf });
    await page.locator("dialog[open] button[type=submit]").click();
    await page.waitForURL(/\/inbox\/[0-9a-f-]{36}$/);
    const itemUrl = page.url();
    await expect(page.getByText("Confiance haute")).toBeVisible();
    await expect(page.getByText(`code projet ${PROJECT}`)).toBeVisible();
    // proposition seulement : rien n'est rattaché avant validation
    await expect(page.getByText("À traiter", { exact: true })).toBeVisible();
    await expect(page.locator("#attach-project_id option:checked")).toContainText(PROJECT);
    await expect(page.locator("#message-a-faire").getByRole("link", { name: `Rattacher au projet ${PROJECT}` })).toBeVisible();
    await page.getByRole("button", { name: "Valider le rattachement" }).click();
    await expect(page.getByRole("heading", { name: "Rattaché à" })).toBeVisible();
    await expect(page.locator("#message-a-faire").getByText("Message traité.")).toBeVisible();

    // Retrouver l'original et sa provenance dans le projet
    await page.getByRole("link", { name: new RegExp(`${PROJECT} — `) }).click();
    await expect(page.getByRole("link", { name: name })).toBeVisible();
    const href = await page.getByRole("link", { name: `${name} (original)` }).getAttribute("href");
    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    expect((await res.body()).equals(pdf)).toBe(true);
    await page.goto(page.url().replace(/tab=documents/, "tab=journal"));
    await expect(page.getByText(`Pièces : ${name}`).first()).toBeVisible();

    // Retraitement / ré-import : même élément, aucun doublon
    await page.goto("/inbox");
    await page.getByRole("button", { name: "Importer dans l'Inbox" }).click();
    await page.locator("dialog[open] input[name=files]").setInputFiles({ name: `copie-${id}.pdf`, mimeType: "application/pdf", buffer: pdf });
    await page.locator("dialog[open] button[type=submit]").click();
    await page.waitForURL(itemUrl);
    await page.getByRole("button", { name: "Recalculer la suggestion" }).click();
    await expect(page.getByText("Enregistré").or(page.getByRole("status"))).toBeVisible();
    await page.goto(`/search?q=${encodeURIComponent(id)}`);
    await expect(page.getByRole("link", { name: new RegExp(`^Inbox .*${id}`) })).toHaveCount(1);

    // Technicien : pas d'Inbox ; lecture : document visible dans le projet sans import
    await login(page, "tech@exemple.test");
    await page.goto("/inbox");
    await expect(page.getByRole("heading", { name: "K'Inbox" })).toHaveCount(0);
  });

  test("messagerie IMAP/SMTP : erreur visible, connexion réelle, synchro sans doublon, réponse envoyée après confirmation, déconnexion", async ({ page }) => {
    const reachable = await new Promise<boolean>((res) => { const s = net.connect(IMAP_PORT, "127.0.0.1", () => { s.end(); res(true); }).on("error", () => res(false)); });
    test.skip(!reachable, "IMAP de test indisponible (scripts/mail-test-server.sh start)");
    test.setTimeout(120_000);
    const id = uniq();
    const folder = `E2E${id}`;
    const sent: string[] = [];
    const smtp = new SMTPServer({
      allowInsecureAuth: true, disabledCommands: ["STARTTLS"], logger: false,
      onAuth: (a, _s, cb) => (a.username === USER && a.password === PASS ? cb(null, { user: USER }) : cb(new Error("Invalid credentials"))),
      onData: (stream, _s, cb) => { let raw = ""; stream.on("data", (d: Buffer) => { raw += d.toString(); }); stream.on("end", () => { sent.push(raw); cb(); }); },
    });
    await new Promise<void>((r) => smtp.listen(SMTP_PORT, "127.0.0.1", () => r()));
    const imap = new ImapFlow({ host: "127.0.0.1", port: IMAP_PORT, secure: false, doSTARTTLS: false, auth: { user: USER, pass: PASS }, logger: false });
    await imap.connect();
    await imap.mailboxCreate(folder);
    try {
      page.on("dialog", (d) => void d.accept());
      await login(page, "cdp@exemple.test");
      await page.goto("/inbox/connection");
      const fill = async (pwd: string) => {
        for (const [k, v] of Object.entries({ from_address: USER, username: USER, folder, imap_host: "127.0.0.1", imap_port: String(IMAP_PORT), smtp_host: "127.0.0.1", smtp_port: String(SMTP_PORT), since_days: "7" })) {
          await page.fill(`input[name=${k}]`, v);
        }
        await page.fill("input[name=password]", pwd);
        await page.locator("input[name=imap_tls]").uncheck();
        await page.locator("input[name=smtp_tls]").uncheck();
        await page.selectOption("select[name=filter]", "contacts");
        await page.getByRole("button", { name: "Tester et enregistrer" }).click();
      };
      await fill("mauvais-mot-de-passe");
      await expect(page.getByText("Authentification refusée : vérifiez l'identifiant et le mot de passe.")).toBeVisible();
      await page.reload();
      await expect(page.getByText("En erreur").first()).toBeVisible();
      await fill(PASS);
      await expect(page.getByText(/Connexion vérifiée \(IMAP et SMTP\)/)).toBeVisible();

      // Un email d'un contact connu (rattachable) et un d'un inconnu (ignoré par le filtre)
      const msg = (from: string, subject: string, mid: string) => Buffer.from([`From: ${from}`, `To: ${USER}`, `Subject: ${subject}`, `Message-ID: <${mid}>`,
        `Date: ${new Date().toUTCString()}`, "Content-Type: text/plain; charset=utf-8", "", `Bonjour, réception prévue. [FICTIF] ${id}`, ""].join("\r\n"));
      await imap.append(folder, msg("Amina <amina@exemple.test>", `Réception ${PROJECT} ${id}`, `${id}@exemple.test`));
      await imap.append(folder, msg("pub@inconnu.test", `Promo ${id}`, `p${id}@inconnu.test`));

      await page.goto("/inbox?view=a_traiter");
      await page.getByRole("button", { name: "Synchroniser" }).click();
      await expect(page.getByText("2 lu(s), 1 importé(s), 0 doublon(s), 1 ignoré(s).")).toBeVisible();
      await page.getByRole("button", { name: "Synchroniser" }).click();
      await expect(page.getByText("0 lu(s), 0 importé(s), 0 doublon(s), 0 ignoré(s).")).toBeVisible();
      await page.reload();
      await page.getByRole("link", { name: new RegExp(`Réception ${PROJECT} ${id}`) }).click();
      await expect(page.getByText(`code projet ${PROJECT}`)).toBeVisible();

      // Réponse : brouillon, puis envoi uniquement après confirmation
      await page.getByRole("button", { name: "Préparer une réponse" }).click();
      await expect(page.locator("#draft-to")).toHaveValue("amina@exemple.test");
      await page.fill("#draft-body", `Bien reçu, merci. [FICTIF] ${id}`);
      await page.getByRole("button", { name: "Enregistrer le brouillon" }).click();
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      expect(sent).toHaveLength(0);
      await page.goto("/inbox?view=brouillons");
      const row = page.locator("tr", { hasText: `Re: Réception ${PROJECT} ${id}` });
      await row.getByRole("button", { name: "Envoyer" }).click();
      await expect(row.getByText("Envoyé")).toBeVisible();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain(`In-Reply-To: <${id}@exemple.test>`);
      await expect(row.getByRole("button", { name: "Envoyer" })).toHaveCount(0);

      // Déconnexion : plus de synchronisation possible, données conservées
      await page.goto("/inbox/connection");
      await page.getByRole("button", { name: "Déconnecter" }).click();
      await expect(page.getByText("Déconnectée").first()).toBeVisible();
      await page.goto("/inbox?view=a_traiter");
      await expect(page.getByRole("button", { name: "Synchroniser" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: new RegExp(`Réception ${PROJECT} ${id}`) })).toBeVisible();
    } finally {
      await imap.logout().catch(() => undefined);
      smtp.close();
    }
  });
});
