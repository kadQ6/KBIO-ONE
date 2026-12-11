#!/usr/bin/env bash
# Sauvegarde nocturne de K'BIO ONE sur le VPS (installée par install-vps.sh dans /etc/cron.d/kbio-one-sauvegarde).
# Base : pg_dump format custom depuis le conteneur db, vérifié par pg_restore --list. Pièces : archive du volume /data/storage.
# Empreintes SHA-256. Conservation : KBIO_BACKUP_DAYS jours (14 par défaut) dans KBIO_BACKUP_DIR (/var/backups/kbio-one).
# Ne touche à aucune autre sauvegarde du serveur. Restauration : voir docs/DEPLOYMENT.md ; exercice : restore-drill.sh.
# État (lot D) : /var/lib/kbio-one/backup-status.json, lu par l'application (alerte administrateur dans Aujourd'hui).
# Copie hors serveur (lot D), DÉSACTIVÉE par défaut : activée seulement si KBIO_OFFSITE_REMOTE est défini dans deploy/.env
# (destination rclone configurée sur le serveur, ex. « kbio-offsite:kbio-one ») ET si /root/.kbio-offsite.pass existe
# (phrase de passe de chiffrement, jamais dans le dépôt). Archive chiffrée (gpg, AES-256) avant envoi ; taille vérifiée.
set -euo pipefail
DIR="${KBIO_DIR:-/opt/kbio-one}/deploy"
DEST="${KBIO_BACKUP_DIR:-/var/backups/kbio-one}"
KEEP="${KBIO_BACKUP_DAYS:-14}"
STATUS_DIR="${KBIO_STATUS_DIR:-/var/lib/kbio-one}"
PASSFILE="${KBIO_OFFSITE_PASSFILE:-/root/.kbio-offsite.pass}"
OUT="$DEST/kbio-one-$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$OUT" "$STATUS_DIR"
chmod 755 "$STATUS_DIR"
status() { # état lisible par l'application (aucun chemin ni détail technique)
  printf '{"state":"%s","at":"%s","offsite":"%s"}\n' "$1" "$(date -u +%FT%TZ)" "$2" > "$STATUS_DIR/backup-status.json.tmp"
  chmod 644 "$STATUS_DIR/backup-status.json.tmp"; mv "$STATUS_DIR/backup-status.json.tmp" "$STATUS_DIR/backup-status.json"
}
trap 'echo "$(date -u +%FT%TZ) ÉCHEC sauvegarde $OUT"; rm -rf "$OUT"; status failed off' ERR
cd "$DIR"
docker compose exec -T db pg_dump -U kbio_owner -d kbio --format=custom --no-owner > "$OUT/db.dump"
docker compose exec -T db pg_restore --list < "$OUT/db.dump" > /dev/null
docker compose exec -T app tar -C /data/storage -czf - . > "$OUT/storage.tar.gz"
gzip -t "$OUT/storage.tar.gz"
(cd "$OUT" && sha256sum db.dump storage.tar.gz > SHA256SUMS)
# Rotation : uniquement les dossiers créés par ce script
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name 'kbio-one-*' -mtime +"$((KEEP - 1))" -exec rm -rf {} +
echo "$(date -u +%FT%TZ) OK $OUT ($(du -sh "$OUT" | cut -f1))"
trap - ERR

# Copie hors serveur (facultative). Un échec ici n'efface pas la sauvegarde locale ; il est signalé aux administrateurs.
REMOTE="${KBIO_OFFSITE_REMOTE:-$(grep -s '^KBIO_OFFSITE_REMOTE=' .env | cut -d= -f2- || true)}"
if [ "${KBIO_SKIP_OFFSITE:-}" = 1 ]; then  # sauvegarde préalable à une mise à jour : état du soir gardé s'il existe
  [ -f "$STATUS_DIR/backup-status.json" ] || status ok off
  exit 0
fi
if [ -z "$REMOTE" ]; then status ok off; exit 0; fi
OFFSITE=failed
ENC="$OUT.tar.gpg"
if [ -s "$PASSFILE" ] && command -v rclone >/dev/null && command -v gpg >/dev/null \
  && tar -C "$DEST" -cf - "$(basename "$OUT")" | gpg --batch --yes --quiet --symmetric --cipher-algo AES256 --passphrase-file "$PASSFILE" -o "$ENC" \
  && rclone copyto "$ENC" "$REMOTE/$(basename "$ENC")" \
  && [ "$(rclone size --json "$REMOTE/$(basename "$ENC")" | sed -n 's/.*"bytes":\([0-9]*\).*/\1/p')" = "$(stat -c %s "$ENC")" ]; then
  OFFSITE=ok
  rclone delete "$REMOTE" --min-age "${KBIO_OFFSITE_DAYS:-30}d" --include 'kbio-one-*.tar.gpg' || true
  echo "$(date -u +%FT%TZ) OK copie hors serveur $REMOTE/$(basename "$ENC")"
else
  echo "$(date -u +%FT%TZ) ÉCHEC copie hors serveur (phrase de passe, rclone, gpg ou envoi)"
fi
rm -f "$ENC"
status ok "$OFFSITE"
[ "$OFFSITE" = ok ]
