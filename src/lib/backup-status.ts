import "server-only";
import { readFile } from "node:fs/promises";
import { backupAlert, parseBackupStatus, type BackupAlert, type BackupStatus } from "@/lib/domain/backup-status";

/**
 * État de la dernière sauvegarde serveur. `BACKUP_STATUS_FILE` absent (développement, hébergement sans ce script) :
 * fonction désactivée, aucune alerte. Défini mais fichier absent ou illisible : alerte « missing ».
 */
export async function loadBackupAlert(now = new Date()): Promise<{ alert: BackupAlert; status: BackupStatus | null } | null> {
  const file = process.env.BACKUP_STATUS_FILE;
  if (!file) return null;
  const status = parseBackupStatus(await readFile(file, "utf8").catch(() => null));
  const alert = backupAlert(status, now);
  return alert ? { alert, status } : null;
}
