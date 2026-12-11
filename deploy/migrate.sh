#!/bin/sh
# Service ponctuel « migrate » (lot D) : seul conteneur qui reçoit le mot de passe du propriétaire de la base.
# Migrations (idempotentes), amorçage facultatif du premier espace, puis activation du rôle applicatif kbio_app.
# L'application démarre ensuite avec kbio_app (non superutilisateur, soumis à la RLS), voir docker-compose.yml.
set -e
cd "$(dirname "$0")/.."
npx tsx scripts/migrate.ts up
if [ -n "$BOOTSTRAP_ADMIN_EMAIL" ]; then
  # Refusé sans effet si un espace existe déjà : sans danger à chaque mise à jour.
  # Le lien d'invitation (usage unique, durée limitée) apparaît dans les journaux du service migrate au premier démarrage.
  npx tsx scripts/bootstrap.ts --tenant-name "$BOOTSTRAP_TENANT_NAME" --slug "$BOOTSTRAP_SLUG" --entity-code "$BOOTSTRAP_ENTITY_CODE" \
    --entity-name "$BOOTSTRAP_ENTITY_NAME" --country "$BOOTSTRAP_COUNTRY" --currency "$BOOTSTRAP_CURRENCY" \
    --admin-email "$BOOTSTRAP_ADMIN_EMAIL" --invite-hours "${BOOTSTRAP_INVITE_HOURS:-48}" || true
fi
npx tsx scripts/app-login.ts
