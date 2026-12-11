#!/usr/bin/env bash
# Préparation du dépôt privé (2026-12-11) : clé de déploiement en lecture seule pour le VPS. À lancer en root, une fois :
#   bash /opt/kbio-one/deploy/setup-deploy-key.sh
# 1. crée /root/.ssh/kbio_deploy (ed25519, sans phrase de passe, lisible par root seul) s'il n'existe pas ;
# 2. fige l'empreinte de github.com (vérifiée contre l'empreinte publiée par GitHub) dans /root/.ssh/known_hosts_github ;
# 3. affiche la clé PUBLIQUE à ajouter dans GitHub : dépôt → Settings → Deploy keys → Add deploy key (sans « Allow write access ») ;
# 4. si la clé est acceptée, bascule /opt/kbio-one sur l'adresse SSH ; sinon ne change rien (relancer après l'ajout).
# La clé privée ne quitte jamais le serveur et n'est jamais affichée. N'utilise ni ne modifie aucune autre clé.
set -euo pipefail
DIR="${KBIO_DIR:-/opt/kbio-one}"
KEY=/root/.ssh/kbio_deploy
KH=/root/.ssh/known_hosts_github
REPO_SSH=git@github.com:kadQ6/KBIO-ONE.git
# Empreinte ed25519 publiée par GitHub (docs.github.com → « GitHub's SSH key fingerprints »)
GITHUB_FP="SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"
[ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
[ -d "$DIR/.git" ] || { echo "$DIR n'est pas une copie git : lancer d'abord l'installation."; exit 1; }
install -d -m 700 /root/.ssh
if [ ! -f "$KEY" ]; then
  ssh-keygen -q -t ed25519 -N "" -C "kbio-one-vps-deploy" -f "$KEY"
  chmod 600 "$KEY"
  echo "Clé créée : $KEY"
fi
if [ ! -s "$KH" ]; then
  tmp=$(mktemp)
  ssh-keyscan -t ed25519 github.com 2>/dev/null > "$tmp"
  fp=$(ssh-keygen -lf "$tmp" | awk '{print $2}')
  if [ "$fp" != "$GITHUB_FP" ]; then rm -f "$tmp"; echo "Empreinte de github.com inattendue ($fp) : arrêt, rien n'est modifié."; exit 1; fi
  install -m 600 "$tmp" "$KH"; rm -f "$tmp"
fi
SSH_CMD="ssh -i $KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$KH -o StrictHostKeyChecking=yes"
echo
echo "Clé publique à ajouter (GitHub → kadQ6/KBIO-ONE → Settings → Deploy keys → Add deploy key, lecture seule) :"
cat "$KEY.pub"
echo
if GIT_SSH_COMMAND="$SSH_CMD" git ls-remote "$REPO_SSH" HEAD >/dev/null 2>&1; then
  git -C "$DIR" config core.sshCommand "$SSH_CMD"
  git -C "$DIR" remote set-url origin "$REPO_SSH"
  git -C "$DIR" fetch -q origin
  echo "Accès SSH vérifié : $DIR utilise désormais $REPO_SSH (clé de déploiement)."
  echo "Le dépôt peut passer en privé ; mises à jour inchangées : bash /root/kbio-install.sh"
else
  echo "Clé pas encore acceptée par GitHub : ajoutez-la puis relancez ce script. Rien n'a été modifié dans $DIR."
fi
