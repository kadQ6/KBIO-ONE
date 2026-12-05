import { CAPABILITIES, ROLES } from "./permissions";

/** Tableau Markdown de la matrice des droits (docs/PERMISSIONS.md, vérifié par test). */
export function permissionsTable(): string {
  const head = `| Capacité | ${ROLES.join(" | ")} |\n|---|${ROLES.map(() => ":-:").join("|")}|`;
  const rows = Object.entries(CAPABILITIES).map(([cap, roles]) =>
    `| \`${cap}\` | ${ROLES.map((r) => ((roles as readonly string[]).includes(r) ? "✔" : "—")).join(" | ")} |`);
  return [head, ...rows].join("\n");
}
