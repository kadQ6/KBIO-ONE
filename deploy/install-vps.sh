#!/usr/bin/env bash
# Installation / mise à jour de K'BIO ONE sur le VPS (Ubuntu, Docker, nginx hôte). À lancer en root :
#   curl -fsSL https://raw.githubusercontent.com/kadQ6/KBIO-ONE/main/deploy/install-vps.sh -o /root/kbio-install.sh && bash /root/kbio-install.sh
# Dépôt privé : le téléchargement ci-dessus n'est plus possible ; la copie /root/kbio-install.sh reste valable
# (elle récupère le code par la clé de déploiement puis exécute la version du dépôt).
# Idempotent. Ne modifie AUCUN autre site : ajoute seulement /etc/nginx/sites-available/one.kbio-conseil.com,
# vérifie la configuration (nginx -t) avant tout rechargement, et retire son propre lien en cas d'erreur.
set -euo pipefail
DOMAIN=one.kbio-conseil.com
DIR=/opt/kbio-one
SITE=/etc/nginx/sites-available/$DOMAIN
[ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
command -v docker >/dev/null || { echo "Docker absent."; exit 1; }
command -v nginx >/dev/null || { echo "nginx absent."; exit 1; }
grep -rqs "sites-enabled" /etc/nginx/nginx.conf || { echo "nginx n'inclut pas sites-enabled : configuration à adapter manuellement."; exit 1; }

# 1. Code et secrets générés sur le serveur (jamais affichés). Dépôt public : HTTPS ; dépôt privé : clé de déploiement
#    (deploy/setup-deploy-key.sh règle l'adresse SSH et core.sshCommand de la copie, donc « git pull » suffit ensuite).
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only
elif [ -f /root/.ssh/kbio_deploy ] && [ -s /root/.ssh/known_hosts_github ]; then
  GIT_SSH_COMMAND="ssh -i /root/.ssh/kbio_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=/root/.ssh/known_hosts_github -o StrictHostKeyChecking=yes" \
    git clone --depth 1 git@github.com:kadQ6/KBIO-ONE.git "$DIR"
  git -C "$DIR" config core.sshCommand "ssh -i /root/.ssh/kbio_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=/root/.ssh/known_hosts_github -o StrictHostKeyChecking=yes"
else git clone --depth 1 https://github.com/kadQ6/KBIO-ONE.git "$DIR"; fi
# Toujours exécuter la version du dépôt qui vient d'être récupérée (une copie ancienne de ce script ne reste pas figée)
if [ "${KBIO_REEXEC:-}" != 1 ] && ! cmp -s "$0" "$DIR/deploy/install-vps.sh"; then KBIO_REEXEC=1 exec bash "$DIR/deploy/install-vps.sh"; fi
cd "$DIR/deploy"
if [ ! -f .env ]; then
  umask 077
  {
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "CONNECTOR_SECRET_KEY=$(openssl rand -base64 32)"
    echo "CRON_SECRET=$(openssl rand -hex 32)"
    echo "APP_DB_PASSWORD=$(openssl rand -hex 24)"
  } > .env
  echo "Secrets créés dans $DIR/deploy/.env (à sauvegarder dans un coffre ; ne pas partager)."
fi
# Compte applicatif de base non superutilisateur (lot D) : ajouté aux installations existantes, une seule fois
if ! grep -q '^APP_DB_PASSWORD=' .env; then
  (umask 077; echo "APP_DB_PASSWORD=$(openssl rand -hex 24)" >> .env)
  echo "Mot de passe du compte applicatif kbio_app ajouté à $DIR/deploy/.env."
fi

# 2. Premier espace et administrateur (une seule fois ; ignoré ensuite)
if ! grep -q '^BOOTSTRAP_ADMIN_EMAIL=' .env; then
  read -rp "Email du premier administrateur : " ADMIN
  read -rp "Nom de l'espace (ex. K'BIO) : " TNAME
  read -rp "Identifiant court de l'espace (minuscules, ex. kbio) : " SLUG
  read -rp "Code de la première entité (MAJUSCULES, ex. KBIO-FR) : " ECODE
  read -rp "Nom de la première entité : " ENAME
  read -rp "Pays (2 lettres, ex. FR) : " COUNTRY
  read -rp "Devise (3 lettres, ex. EUR) : " CUR
  {
    printf 'BOOTSTRAP_ADMIN_EMAIL=%s\n' "$ADMIN"
    printf 'BOOTSTRAP_TENANT_NAME="%s"\n' "$TNAME"
    printf 'BOOTSTRAP_SLUG=%s\n' "$SLUG"
    printf 'BOOTSTRAP_ENTITY_CODE=%s\n' "$ECODE"
    printf 'BOOTSTRAP_ENTITY_NAME="%s"\n' "$ENAME"
    printf 'BOOTSTRAP_COUNTRY=%s\n' "$COUNTRY"
    printf 'BOOTSTRAP_CURRENCY=%s\n' "$CUR"
  } >> .env
fi

# 3. Application (construite depuis GitHub) + base + tâches planifiées
mkdir -p /var/lib/kbio-one && chmod 755 /var/lib/kbio-one  # état des sauvegardes, lu par l'application
if [ -n "$(docker compose ps -a -q app 2>/dev/null)" ]; then
  # Déjà installée : sauvegarde, construction, démarrage et retour arrière automatique en cas d'échec
  bash "$DIR/deploy/update-vps.sh"
else
  GIT_SHA=$(git -C "$DIR" rev-parse HEAD) docker compose up -d --build
  git -C "$DIR" rev-parse HEAD > .deployed-commit
fi
echo -n "Démarrage"
for _ in $(seq 90); do curl -fsS http://127.0.0.1:41380/api/health >/dev/null 2>&1 && break; echo -n "."; sleep 2; done; echo
body=$(curl -fsS http://127.0.0.1:41380/api/health) || { echo "L'application ne répond pas : docker compose logs migrate app"; exit 1; }
echo "$body"
# Audit 2026-12 : la base doit avoir toutes les migrations du code en service
printf '%s' "$body" | grep -q '"up_to_date":true' || { echo "Base en retard sur le code (migrations.up_to_date ≠ true) : docker compose logs migrate"; exit 1; }
echo

# 3 bis. Sauvegarde nocturne (03:20 UTC, 14 jours gardés dans /var/backups/kbio-one) ; fichier propre à K'BIO ONE
CRON=/etc/cron.d/kbio-one-sauvegarde
LINE="20 3 * * * root bash $DIR/deploy/backup-vps.sh >>/var/log/kbio-one-sauvegarde.log 2>&1"
if [ "$(cat "$CRON" 2>/dev/null)" != "$LINE" ]; then printf '%s\n' "$LINE" > "$CRON"; chmod 644 "$CRON"; echo "Sauvegarde nocturne programmée ($CRON)."; fi

# 4. Site nginx (nouveau fichier uniquement), vérifié avant rechargement
if [ ! -f "$SITE" ]; then
  cp "$DIR/deploy/nginx-$DOMAIN.conf" "$SITE"
  ln -sf "$SITE" /etc/nginx/sites-enabled/$DOMAIN
  if ! nginx -t; then
    rm -f /etc/nginx/sites-enabled/$DOMAIN "$SITE"
    echo "Configuration nginx refusée : site retiré, rien n'a été rechargé."; exit 1
  fi
  systemctl reload nginx
fi

# 4 bis. Durcissement du site existant (ce fichier uniquement) : version nginx masquée, IP client fiable (X-Real-IP)
if ! grep -q "server_tokens off" "$SITE" || ! grep -q "X-Real-IP" "$SITE"; then
  cp "$SITE" "$SITE.avant-durcissement"
  grep -q "server_tokens off" "$SITE" || sed -i 's/^\(\s*\)client_max_body_size 25m;/\1client_max_body_size 25m;\n\1server_tokens off;/' "$SITE"
  grep -q "X-Real-IP" "$SITE" || sed -i 's/^\(\s*\)proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/\1proxy_set_header X-Real-IP $remote_addr;\n\1proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;/' "$SITE"
  if nginx -t; then systemctl reload nginx; rm -f "$SITE.avant-durcissement"; echo "Site nginx durci."
  else cp "$SITE.avant-durcissement" "$SITE"; rm -f "$SITE.avant-durcissement"; echo "Durcissement nginx refusé par nginx -t : fichier restauré."; fi
fi

# 5. Certificat HTTPS (Let's Encrypt) pour ce seul nom
if ! grep -q "ssl_certificate" "$SITE"; then
  command -v certbot >/dev/null || apt-get install -y certbot python3-certbot-nginx
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect
fi

# 6. Lien d'invitation administrateur (premier démarrage uniquement)
echo
docker compose logs migrate 2>/dev/null | grep -A1 "Lien d'invitation" | tail -2 || true
echo "Terminé : https://$DOMAIN"
