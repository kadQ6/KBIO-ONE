#!/bin/sh
# Démarrage : migrations (idempotentes), amorçage facultatif du premier espace, puis serveur.
set -e
cd "$(dirname "$0")/.."
npx tsx scripts/migrate.ts up
if [ -n "$BOOTSTRAP_ADMIN_EMAIL" ]; then
  # Refusé sans effet si un espace existe déjà : sans danger à chaque redémarrage.
  # Le lien d'invitation (usage unique, durée limitée) apparaît dans les journaux du conteneur au premier démarrage.
  npx tsx scripts/bootstrap.ts --tenant-name "$BOOTSTRAP_TENANT_NAME" --slug "$BOOTSTRAP_SLUG" --entity-code "$BOOTSTRAP_ENTITY_CODE" \
    --entity-name "$BOOTSTRAP_ENTITY_NAME" --country "$BOOTSTRAP_COUNTRY" --currency "$BOOTSTRAP_CURRENCY" \
    --admin-email "$BOOTSTRAP_ADMIN_EMAIL" --invite-hours "${BOOTSTRAP_INVITE_HOURS:-48}" || true
fi
exec npx next start -p "${PORT:-3000}" -H "${HOSTNAME:-0.0.0.0}"
