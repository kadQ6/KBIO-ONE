#!/bin/sh
# Démarrage du serveur. Les migrations sont faites avant, par le service ponctuel « migrate » (deploy/migrate.sh) :
# l'application se connecte avec le rôle kbio_app et ne peut ni migrer ni modifier le schéma.
set -e
cd "$(dirname "$0")/.."
exec npx next start -p "${PORT:-3000}" -H "${HOSTNAME:-0.0.0.0}"
