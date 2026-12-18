#!/usr/bin/env bash
# Mise à jour de K'BIO ONE avec retour arrière automatique (lot D). Appelé par install-vps.sh quand l'application
# est déjà installée ; utilisable seul, en root, une fois le code récupéré (git pull) :
#   bash /opt/kbio-one/deploy/update-vps.sh [commit_précédent]
# 1. sauvegarde complète (backup-vps.sh) ; 2. image en service conservée sous kbio-one:prev-<commit> ;
# 3. construction puis démarrage (migrations par le service « migrate ») ; 4. contrôle /api/health pendant 3 min.
# En cas d'échec : annulation des migrations ajoutées (fichiers .down.sql de la nouvelle version), retour du code et de
# l'image précédents, redémarrage, contrôle. La base n'est jamais restaurée automatiquement : la commande est affichée.
# Ne supprime aucun volume ; seule la dernière image kbio-one:prev-* est gardée (décision 2026-12-18) et le cache de
# construction Docker est vidé après une mise à jour réussie. Refus de démarrer s'il reste moins de 5 Go libres.
set -euo pipefail
DIR="${KBIO_DIR:-/opt/kbio-one}"
HEALTH=http://127.0.0.1:41380/api/health
cd "$DIR/deploy"
[ -f .env ] || { echo "deploy/.env absent : lancer d'abord install-vps.sh."; exit 1; }

NEW=$(git -C "$DIR" rev-parse HEAD)
PREV="${1:-$(cat .deployed-commit 2>/dev/null || git -C "$DIR" rev-parse -q --verify ORIG_HEAD || echo "$NEW")}"
echo "Mise à jour ${PREV:0:12} → ${NEW:0:12}"
# Espace disque (incident 2026-12-18 : disque plein en cours de mise à jour, fichiers du dépôt tronqués)
FREE_KB=$(df -Pk "$DIR" | awk 'NR==2 {print $4}')
if [ "${FREE_KB:-0}" -lt $((5 * 1024 * 1024)) ]; then
  echo "Espace disque insuffisant : $((FREE_KB / 1024 / 1024)) Go libres, 5 Go requis. Mise à jour annulée, rien n'a été changé."
  echo "Voir : df -h / ; docker system df"
  git -C "$DIR" reset -q --keep "$PREV" || true
  exit 1
fi
# Commit inscrit dans l'image (affiché par /api/health et Paramètres › Version)
export GIT_SHA="$NEW"

# Santé + schéma à jour (audit 2026-12) : /api/health répond 200 même si la base est en retard sur le code,
# on exige donc aussi migrations.up_to_date = true. « lenient » (retour arrière vers une version antérieure au champ) :
# seul un « false » explicite est refusé.
wait_health() {
  local mode="${1:-strict}" body=""
  for _ in $(seq 90); do
    if body=$(curl -fsS "$HEALTH" 2>/dev/null); then
      printf '%s' "$body" | grep -q '"up_to_date":true' && return 0
      [ "$mode" = lenient ] && ! printf '%s' "$body" | grep -q '"up_to_date":false' && return 0
    fi
    sleep 2
  done
  echo "Santé non conforme : ${body:-aucune réponse} (migrations.up_to_date doit valoir true)"
  return 1
}
applied() { docker compose exec -T db psql -U kbio_owner -d kbio -Atc "SELECT name FROM schema_migrations ORDER BY name" 2>/dev/null || true; }

# 1. Sauvegarde avant toute modification (base + pièces), dans /var/backups/kbio-one
KBIO_SKIP_OFFSITE=1 bash "$DIR/deploy/backup-vps.sh" | tail -1 || { echo "Sauvegarde préalable en échec : mise à jour annulée, rien n'a été changé en service."; git -C "$DIR" reset -q --keep "$PREV"; exit 1; }
BACKUP=$(ls -1d "${KBIO_BACKUP_DIR:-/var/backups/kbio-one}"/kbio-one-* 2>/dev/null | tail -1)
BEFORE=$(applied)

# 2. Image actuellement en service conservée pour le retour arrière
if docker image inspect kbio-one:latest >/dev/null 2>&1; then docker image tag kbio-one:latest "kbio-one:prev-${PREV:0:12}"; fi

# 3. Construction (l'ancienne version continue de tourner pendant ce temps), puis démarrage
if ! docker compose build; then
  echo "Construction en échec : rien n'a été changé en service. Retour du code à ${PREV:0:12}."
  git -C "$DIR" reset -q --keep "$PREV"
  exit 1
fi
if docker compose up -d --remove-orphans && wait_health; then
  echo "$NEW" > .deployed-commit
  docker image ls --filter 'reference=kbio-one:prev-*' --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' | sort -r | tail -n +2 | cut -f2 \
    | xargs -r docker image rm >/dev/null 2>&1 || true
  # Cache de construction : temporaire, recréé à la prochaine construction (aucune donnée)
  docker builder prune -af >/dev/null 2>&1 || true
  echo "Mise à jour réussie (${NEW:0:12}). Sauvegarde préalable : $BACKUP"
  exit 0
fi

# 4. Échec : retour arrière
echo "ÉCHEC du démarrage de la nouvelle version : retour arrière."
docker compose logs --tail 40 migrate app 2>/dev/null || true
AFTER=$(applied)
ADDED=$(comm -13 <(printf '%s\n' "$BEFORE" | sort) <(printf '%s\n' "$AFTER" | sort) | grep -c . || true)
docker compose stop app >/dev/null 2>&1 || true
ROLLBACK_OK=1
for _ in $(seq "$ADDED"); do
  docker compose run --rm --no-deps --entrypoint npx migrate tsx scripts/migrate.ts down || { ROLLBACK_OK=0; break; }
done
git -C "$DIR" reset -q --keep "$PREV"
if docker image inspect "kbio-one:prev-${PREV:0:12}" >/dev/null 2>&1; then docker image tag "kbio-one:prev-${PREV:0:12}" kbio-one:latest; fi
# Quelques essais : le port de l'ancien conteneur peut être libéré avec un léger retard
STARTED=0
for _ in 1 2 3; do docker compose up -d --no-build --remove-orphans && { STARTED=1; break; }; sleep 5; done
if [ "$ROLLBACK_OK" = 1 ] && [ "$STARTED" = 1 ] && wait_health lenient; then
  echo "Retour arrière terminé : version ${PREV:0:12} en service ($ADDED migration(s) annulée(s))."
else
  echo "Retour arrière INCOMPLET. Restauration de la base depuis la sauvegarde d'avant mise à jour :"
  echo "  $BACKUP  (procédure : docs/DEPLOYMENT.md, « Restaurer »)"
fi
exit 1
