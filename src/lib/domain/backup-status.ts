/**
 * Alerte de sauvegarde (lot D, 2026-12-11). Le script serveur deploy/backup-vps.sh écrit son dernier résultat dans un
 * fichier JSON monté en lecture seule dans l'application ; seuls les administrateurs voient l'alerte (Aujourd'hui).
 */
export type BackupStatus = { state: "ok" | "failed"; at: string; offsite?: "ok" | "failed" | "off" };
export type BackupAlert = "failed" | "offsite_failed" | "stale" | "missing";

/** Lit le contenu du fichier d'état ; null si illisible ou mal formé. */
export function parseBackupStatus(raw: string | null): BackupStatus | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if ((v.state !== "ok" && v.state !== "failed") || typeof v.at !== "string" || Number.isNaN(Date.parse(v.at))) return null;
    const offsite = v.offsite === "ok" || v.offsite === "failed" || v.offsite === "off" ? v.offsite : undefined;
    return { state: v.state, at: v.at, ...(offsite ? { offsite } : {}) };
  } catch {
    return null;
  }
}

/** Alerte à afficher : échec, copie hors serveur en échec, dernière réussite trop ancienne (36 h par défaut), ou état absent. */
export function backupAlert(status: BackupStatus | null, now: Date, maxHours = 36): BackupAlert | null {
  if (!status) return "missing";
  if (status.state === "failed") return "failed";
  if (now.getTime() - Date.parse(status.at) > maxHours * 3_600_000) return "stale";
  if (status.offsite === "failed") return "offsite_failed";
  return null;
}
