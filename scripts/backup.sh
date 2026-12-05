#!/usr/bin/env bash
# Sauvegarde complète : base (pg_dump format custom) + pièces (STORAGE_DIR, ou bucket si STORAGE_DRIVER=s3), avec empreintes SHA-256.
# Usage : scripts/backup.sh [dossier_destination]   (DATABASE_URL et STORAGE_DIR lus dans l'environnement ou .env)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a
: "${DATABASE_URL:?DATABASE_URL requis}"
STORAGE_DIR="${STORAGE_DIR:-storage}"
DEST="${1:-backups}/kbio-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$DEST"
pg_dump --format=custom --no-owner --file="$DEST/db.dump" "$DATABASE_URL"
if [ "${STORAGE_DRIVER:-local}" = "s3" ]; then
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  npx tsx --conditions=react-server scripts/storage-sync.ts from-s3 "$TMP"
  tar -C "$TMP" -czf "$DEST/storage.tar.gz" .
elif [ -d "$STORAGE_DIR" ]; then tar -C "$STORAGE_DIR" -czf "$DEST/storage.tar.gz" .; else tar -czf "$DEST/storage.tar.gz" -T /dev/null; fi
(cd "$DEST" && sha256sum db.dump storage.tar.gz > SHA256SUMS)
echo "$DEST"
