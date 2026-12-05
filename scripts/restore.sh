#!/usr/bin/env bash
# Restauration d'une sauvegarde de scripts/backup.sh vers une base CIBLE (jamais implicite) et un dossier de pièces.
# Usage : scripts/restore.sh <dossier_sauvegarde> <url_base_cible> <dossier_pieces_cible | s3>
# « s3 » : pièces renvoyées dans le bucket configuré (variables S3_*), intégrité vérifiée.
# La base cible doit exister et être vide (ex. createdb) ; les rôles kbio_app/kbio_system doivent exister sur le serveur.
set -euo pipefail
SRC="${1:?dossier de sauvegarde}"; TARGET="${2:?URL de la base cible}"; FILES="${3:?dossier de pièces cible}"
(cd "$SRC" && sha256sum --check --quiet SHA256SUMS)
n=$(psql "$TARGET" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")
[ "$n" = "0" ] || { echo "Refus : la base cible n'est pas vide ($n tables)." >&2; exit 1; }
[ "$FILES" = "s3" ] || [ ! -e "$FILES" ] || [ -z "$(ls -A "$FILES")" ] || { echo "Refus : le dossier de pièces cible n'est pas vide." >&2; exit 1; }
pg_restore --exit-on-error --no-owner --dbname="$TARGET" "$SRC/db.dump"
if [ "$FILES" = "s3" ]; then
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  tar -C "$TMP" -xzf "$SRC/storage.tar.gz"
  (cd "$(dirname "$0")/.." && npx tsx --conditions=react-server scripts/storage-sync.ts to-s3 "$TMP")
else
  mkdir -p "$FILES" && tar -C "$FILES" -xzf "$SRC/storage.tar.gz"
fi
echo "Restauration terminée vers la base cible et $FILES"
