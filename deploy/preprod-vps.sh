#!/usr/bin/env bash
# Préproduction isolée de K'BIO ONE sur le VPS (2026-12-12). En root :
#   bash /opt/kbio-one/deploy/preprod-vps.sh [branche|commit]              données FICTIVES (par défaut, recommandé)
#   bash /opt/kbio-one/deploy/preprod-vps.sh [branche|commit] --copie-prod  copie de la dernière sauvegarde de production, assainie
#   bash /opt/kbio-one/deploy/preprod-vps.sh --arret                       arrêt (données gardées) ; --suppression : arrêt + volumes supprimés
# Isolation : dossier /opt/kbio-preprod, projet Docker « kbio-preprod » (réseau, volumes, image kbio-one:preprod), secrets propres
# (deploy/.env.preprod, générés ici, jamais affichés), aucune tâche planifiée, écoute 127.0.0.1:41381 uniquement, pas de site nginx.
# Ne touche ni au projet « kbio-one », ni à ses volumes, ni à ses sauvegardes (lecture seule de la sauvegarde choisie).
# Accès depuis un poste : ssh -L 41381:127.0.0.1:41381 root@<vps>   puis http://localhost:41381
set -euo pipefail
PRE="${KBIO_PREPROD_DIR:-/opt/kbio-preprod}"
PROD="${KBIO_DIR:-/opt/kbio-one}"
DEST="${KBIO_BACKUP_DIR:-/var/backups/kbio-one}"
REPO="$(git -C "$PROD" remote get-url origin)"
dc() { docker compose -f "$PRE/deploy/docker-compose.preprod.yml" --env-file "$PRE/deploy/.env.preprod" "$@"; }

case "${1:-}" in
  --arret) dc stop; echo "Préproduction arrêtée (données gardées)."; exit 0 ;;
  --suppression)
    read -r -p "Supprimer la préproduction ET ses données (volumes kbio-preprod_*) ? Tapez SUPPRIMER : " a
    [ "$a" = SUPPRIMER ] || { echo "Annulé."; exit 1; }
    dc down -v; echo "Préproduction supprimée."; exit 0 ;;
esac
REF="${1:-main}"; MODE="${2:-fictif}"

# Code : clone séparé (même accès que la production : clé de déploiement éventuelle reprise)
if [ ! -d "$PRE/.git" ]; then
  SSHCMD="$(git -C "$PROD" config --get core.sshCommand || true)"
  if [ -n "$SSHCMD" ]; then GIT_SSH_COMMAND="$SSHCMD" git clone -q "$REPO" "$PRE"; git -C "$PRE" config core.sshCommand "$SSHCMD"; else git clone -q "$REPO" "$PRE"; fi
fi
git -C "$PRE" fetch -q origin
git -C "$PRE" checkout -q --detach "origin/$REF" 2>/dev/null || git -C "$PRE" checkout -q --detach "$REF"
echo "Code : $(git -C "$PRE" log -1 --format='%h %s')"

# Secrets propres à la préproduction (différents de la production)
ENVF="$PRE/deploy/.env.preprod"
if [ ! -s "$ENVF" ]; then
  umask 077
  { echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"; echo "APP_DB_PASSWORD=$(openssl rand -hex 24)"
    echo "CONNECTOR_SECRET_KEY=$(openssl rand -base64 32)"; echo "CRON_SECRET=$(openssl rand -hex 32)"
    echo "SEED_PASSWORD=Pre-$(openssl rand -hex 8)"; } > "$ENVF"
fi

GIT_SHA=$(git -C "$PRE" rev-parse HEAD) dc build migrate
dc up -d db
for _ in $(seq 60); do dc exec -T db pg_isready -U kbio_owner -d kbio >/dev/null 2>&1 && break; sleep 2; done
EMPTY=$(dc exec -T db psql -U kbio_owner -d kbio -Atc "SELECT to_regclass('public.tenants') IS NULL")

if [ "$MODE" = "--copie-prod" ] && [ "$EMPTY" = t ]; then
  SRC=$(ls -1d "$DEST"/kbio-one-* 2>/dev/null | tail -1)
  [ -n "$SRC" ] || { echo "Aucune sauvegarde de production dans $DEST."; exit 1; }
  echo "Copie de $SRC : données RÉELLES (clients, RH, finances). Accès à réserver aux personnes habilitées."
  read -r -p "Confirmer la copie assainie en préproduction ? Tapez COPIER : " a
  [ "$a" = COPIER ] || { echo "Annulé."; exit 1; }
  (cd "$SRC" && sha256sum --check --quiet SHA256SUMS)
  dc exec -T db psql -q -U kbio_owner -d kbio -v ON_ERROR_STOP=1 -c "DO \$\$BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_authenticated') THEN CREATE ROLE app_authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='kbio_system') THEN CREATE ROLE kbio_system NOLOGIN BYPASSRLS; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='kbio_app') THEN CREATE ROLE kbio_app NOLOGIN NOBYPASSRLS NOINHERIT; END IF; END\$\$;"
  dc exec -T db pg_restore -U kbio_owner -d kbio --no-owner --exit-on-error < "$SRC/db.dump"
  # Assainissement : aucune session, aucun secret de messagerie, connexions coupées, double authentification remise à zéro
  # (secrets chiffrés avec la clé de production, illisibles ici), invitations révoquées, brouillons d'e-mail non envoyés supprimés.
  dc exec -T db psql -q -U kbio_owner -d kbio -v ON_ERROR_STOP=1 <<'SQL'
DELETE FROM sessions;
DELETE FROM connection_secrets;
UPDATE connections SET status = 'deconnecte';
DO $$BEGIN IF to_regclass('public.user_mfa') IS NOT NULL THEN DELETE FROM mfa_challenges; DELETE FROM user_mfa; END IF; END$$;
UPDATE invitations SET revoked_at = now() WHERE accepted_at IS NULL AND revoked_at IS NULL;
DELETE FROM email_drafts WHERE status <> 'envoye';
SQL
  dc run --rm --no-deps -T --entrypoint tar app -C /data/storage -xzf - < "$SRC/storage.tar.gz"
  echo "✔ copie assainie restaurée (comptes : mots de passe de production ; double authentification à réactiver)."
fi

# Migrations (synchrones) : sur une copie de production, elles rejouent aussi la mise à jour vers ce code — répétition de la livraison
dc run --rm migrate
if [ "$MODE" != "--copie-prod" ] && [ "$EMPTY" = t ]; then
  dc run --rm --no-deps -e NODE_ENV=development -e "SEED_PASSWORD=$(grep '^SEED_PASSWORD=' "$ENVF" | cut -d= -f2-)" \
    -e "DATABASE_URL=postgres://kbio_owner:$(grep '^POSTGRES_PASSWORD=' "$ENVF" | cut -d= -f2-)@db:5432/kbio" --entrypoint npx migrate tsx scripts/seed.ts
  echo "✔ données FICTIVES chargées : comptes *@exemple.test, mot de passe dans $ENVF (SEED_PASSWORD)."
fi
dc up -d app
for _ in $(seq 90); do curl -fsS http://127.0.0.1:41381/api/health >/dev/null 2>&1 && break; sleep 2; done
body=$(curl -fsS http://127.0.0.1:41381/api/health) && echo "$body"
# Audit 2026-12 : la base doit avoir toutes les migrations du code en service
printf '%s' "$body" | grep -q '"up_to_date":true' || { echo "Préproduction : base en retard sur le code (migrations.up_to_date ≠ true)"; exit 1; }
echo "Préproduction prête : tunnel « ssh -L 41381:127.0.0.1:41381 root@<vps> » puis http://localhost:41381"
