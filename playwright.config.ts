import { defineConfig, devices } from "@playwright/test";

/** E2E : nécessite une base migrée + seed fictif (`npm run db:seed`) et un build (`npm run build`). */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  // CI : une relance (échecs ponctuels signalés « flaky » dans le rapport, pas masqués) ; en local : aucune
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3100",
    trace: "off",
    // Fuseau fixe : l'application affiche les dates dans le fuseau de l'appareil (cookie kbio_tz)
    timezoneId: "Europe/Paris",
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /mobile\.spec\.ts/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /mobile\.spec\.ts/ },
  ],
  // IA : clé factice + faux serveur local (tests/fake-anthropic.ts) — aucun appel réel au fournisseur.
  webServer: process.env.E2E_BASE_URL ? undefined : {
    command: "npx next start -p 3100", url: "http://localhost:3100/login", reuseExistingServer: true, timeout: 60_000,
    // E2E_APP_DATABASE_URL (CI) : le serveur tourne avec le rôle kbio_app, comme en production ; les tests gardent DATABASE_URL
    env: { ...(process.env as Record<string, string>), DATABASE_URL: process.env.E2E_APP_DATABASE_URL ?? process.env.DATABASE_URL ?? "", ANTHROPIC_API_KEY: "e2e-cle-factice", ANTHROPIC_BASE_URL: `http://127.0.0.1:${process.env.E2E_FAKE_ANTHROPIC_PORT ?? 4599}` },
  },
});
