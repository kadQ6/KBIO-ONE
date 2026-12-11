#!/usr/bin/env bash
# Exercice de restauration (lot D) : restaure une sauvegarde de backup-vps.sh dans une base JETABLE (conteneur
# postgres temporaire, sans volume, supprimé à la fin) et la compare à la base en service. Ne touche ni à la base
# en service, ni à ses volumes, ni aux pièces. En root sur le VPS :
#   bash /opt/kbio-one/deploy/restore-drill.sh [dossier_sauvegarde]     (par défaut : la plus récente)
set -euo pipefail
DIR="${KBIO_DIR:-/opt/kbio-one}/deploy"
DEST="${KBIO_BACKUP_DIR:-/var/backups/kbio-one}"
SRC="${1:-$(ls -1d "$DEST"/kbio-one-* 2>/dev/null | tail -1)}"
[ -n "$SRC" ] && [ -f "$SRC/db.dump" ] || { echo "Aucune sauvegarde trouvée dans $DEST."; exit 1; }
NAME="kbio-restore-drill-$$"
cd "$DIR"
echo "Exercice sur $SRC"
(cd "$SRC" && sha256sum --check --quiet SHA256SUMS) && echo "✔ empreintes SHA-256"
gzip -t "$SRC/storage.tar.gz" && echo "✔ archive des pièces lisible ($(tar -tzf "$SRC/storage.tar.gz" | grep -vc '/$') fichiers)"

trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
docker run -d --rm --name "$NAME" --network none -e POSTGRES_USER=kbio_owner -e POSTGRES_PASSWORD="$(openssl rand -hex 16)" \
  -e POSTGRES_DB=kbio postgres:16-alpine >/dev/null
for _ in $(seq 60); do docker exec "$NAME" pg_isready -U kbio_owner -d kbio >/dev/null 2>&1 && break; sleep 1; done
sleep 2
docker exec "$NAME" pg_isready -U kbio_owner -d kbio >/dev/null
# Rôles globaux (hors sauvegarde) attendus par les droits de la base
docker exec -i "$NAME" psql -q -U kbio_owner -d kbio -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE ROLE app_authenticated NOLOGIN;
CREATE ROLE kbio_system NOLOGIN BYPASSRLS;
CREATE ROLE kbio_app NOLOGIN NOBYPASSRLS NOINHERIT;
SQL
docker exec -i "$NAME" pg_restore -U kbio_owner -d kbio --exit-on-error --no-owner < "$SRC/db.dump"
echo "✔ base restaurée sans erreur"

Q="SELECT (SELECT count(*) FROM pg_tables WHERE schemaname IN ('public','app')) || ' tables, '
   || (SELECT count(*) FROM pg_policies) || ' politiques RLS, '
   || (SELECT count(*) FROM schema_migrations) || ' migrations (dernière ' || (SELECT max(name) FROM schema_migrations) || ')'"
C="SELECT 'espaces ' || (SELECT count(*) FROM tenants) || ', utilisateurs ' || (SELECT count(*) FROM users)
   || ', projets ' || (SELECT count(*) FROM projects) || ', documents ' || (SELECT count(*) FROM documents)
   || ', audit ' || (SELECT count(*) FROM audit_events)"
R_SCHEMA=$(docker exec "$NAME" psql -U kbio_owner -d kbio -Atc "$Q")
P_SCHEMA=$(docker compose exec -T db psql -U kbio_owner -d kbio -Atc "$Q")
echo "  restaurée : $R_SCHEMA"
echo "  en service : $P_SCHEMA"
echo "  données restaurées : $(docker exec "$NAME" psql -U kbio_owner -d kbio -Atc "$C")"
echo "  données en service : $(docker compose exec -T db psql -U kbio_owner -d kbio -Atc "$C")"
# Verdict : structure identique, ou sauvegarde antérieure à des migrations appliquées depuis (ex. sauvegarde préalable
# à une mise à jour) : elle est alors valable si toutes ses migrations figurent dans la base en service.
M="SELECT name FROM schema_migrations ORDER BY name"
R_MIG=$(docker exec "$NAME" psql -U kbio_owner -d kbio -Atc "$M")
P_MIG=$(docker compose exec -T db psql -U kbio_owner -d kbio -Atc "$M")
LATER=$(comm -13 <(printf '%s\n' "$R_MIG") <(printf '%s\n' "$P_MIG") | grep . || true)
UNKNOWN=$(comm -23 <(printf '%s\n' "$R_MIG") <(printf '%s\n' "$P_MIG") | grep . || true)
if [ "$R_SCHEMA" = "$P_SCHEMA" ]; then
  echo "EXERCICE RÉUSSI : structure identique (les données en service peuvent avoir avancé depuis la sauvegarde)."
elif [ -z "$UNKNOWN" ] && [ -n "$LATER" ]; then
  echo "EXERCICE RÉUSSI : sauvegarde antérieure à $(echo "$LATER" | wc -l) migration(s) appliquée(s) depuis : $(echo "$LATER" | tr '\n' ' ')"
  echo "  Une restauration réelle serait suivie de ces migrations (service migrate au démarrage)."
else
  echo "ÉCART de structure entre la sauvegarde et la base en service : à examiner avant de compter sur cette sauvegarde."
  exit 1
fi
