#!/usr/bin/env bash
# Sauvegarde nocturne de K'BIO ONE sur le VPS (installée par install-vps.sh dans /etc/cron.d/kbio-one-sauvegarde).
# Base : pg_dump format custom depuis le conteneur db, vérifié par pg_restore --list. Pièces : archive du volume /data/storage.
# Empreintes SHA-256. Conservation : KBIO_BACKUP_DAYS jours (14 par défaut) dans KBIO_BACKUP_DIR (/var/backups/kbio-one).
# Ne touche à aucune autre sauvegarde du serveur. Restauration : voir docs/DEPLOYMENT.md.
set -euo pipefail
DIR="${KBIO_DIR:-/opt/kbio-one}/deploy"
DEST="${KBIO_BACKUP_DIR:-/var/backups/kbio-one}"
KEEP="${KBIO_BACKUP_DAYS:-14}"
OUT="$DEST/kbio-one-$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$OUT"
trap 'echo "$(date -u +%FT%TZ) ÉCHEC sauvegarde $OUT"; rm -rf "$OUT"' ERR
cd "$DIR"
docker compose exec -T db pg_dump -U kbio_owner -d kbio --format=custom --no-owner > "$OUT/db.dump"
docker compose exec -T db pg_restore --list < "$OUT/db.dump" > /dev/null
docker compose exec -T app tar -C /data/storage -czf - . > "$OUT/storage.tar.gz"
gzip -t "$OUT/storage.tar.gz"
(cd "$OUT" && sha256sum db.dump storage.tar.gz > SHA256SUMS)
# Rotation : uniquement les dossiers créés par ce script
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name 'kbio-one-*' -mtime +"$((KEEP - 1))" -exec rm -rf {} +
echo "$(date -u +%FT%TZ) OK $OUT ($(du -sh "$OUT" | cut -f1))"
