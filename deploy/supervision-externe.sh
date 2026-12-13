#!/usr/bin/env bash
# Supervision indépendante du VPS (2026-12-12) : à exécuter depuis une AUTRE machine, toutes les 5 à 15 minutes.
# Prévu pour la tâche planifiée (cron) de l'hébergement web Hostinger, déjà utilisé pour la copie hors serveur :
# hPanel → Sites web → Avancé → Tâches Cron → commande « bash $HOME/kbio-supervision.sh », e-mail de sortie activé.
# N'écrit RIEN quand tout va bien ; en cas de panne, écrit un message (le cron l'envoie alors par e-mail).
# Une alerte par incident : rappel toutes les KBIO_SUP_REPEAT_MIN minutes (60) tant que la panne dure, puis message de rétablissement.
# Lecture seule, aucun secret : /api/health (dont migrations.up_to_date), /login et date d'expiration du certificat.
set -u
BASE="${KBIO_SUP_URL:-https://one.kbio-conseil.com}"
STATE="${KBIO_SUP_STATE:-$HOME/.kbio-supervision.state}"
REPEAT="${KBIO_SUP_REPEAT_MIN:-60}"
problems=()

ok=0
for i in 1 2 3; do
  body=$(curl -sS --max-time 15 -w '\n%{http_code}' "$BASE/api/health" 2>&1)
  code=$(printf '%s' "$body" | tail -1)
  if [ "$code" = 200 ] && printf '%s' "$body" | grep -q '"status":"ok"'; then ok=1; break; fi
  [ "$i" -lt 3 ] && sleep 20
done
[ "$ok" = 1 ] || problems+=("Santé : HTTP ${code:-aucune réponse} — $(printf '%s' "$body" | sed '$d' | head -c 300)")
# Audit 2026-12 : base en retard sur le code (ou l'inverse) — l'application répond 200 mais le schéma n'est pas celui attendu
if [ "$ok" = 1 ] && printf '%s' "$body" | grep -q '"up_to_date":false'; then
  problems+=("Migrations : base en retard sur le code — $(printf '%s' "$body" | sed '$d' | grep -o '"migrations":{[^}]*}' | head -c 300)")
fi

login=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$BASE/login" 2>/dev/null || true)
[ "$login" = 200 ] || problems+=("Page de connexion : HTTP $login")

if command -v openssl >/dev/null; then
  host=$(printf '%s' "$BASE" | sed -E 's#^https?://([^/:]+).*#\1#')
  end=$(echo | openssl s_client -connect "$host:443" -servername "$host" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [ -n "$end" ]; then
    left=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
    [ "$left" -ge 14 ] || problems+=("Certificat HTTPS : expire dans $left jour(s) ($end)")
  else
    problems+=("Certificat HTTPS : illisible")
  fi
fi

now=$(date +%s)
last=$(cat "$STATE" 2>/dev/null || echo "")
if [ ${#problems[@]} -eq 0 ]; then
  if [ -n "$last" ]; then echo "K'BIO ONE rétabli ($(date -u +%FT%TZ)) — $BASE répond normalement."; rm -f "$STATE"; fi
  exit 0
fi
if [ -z "$last" ] || [ $(( now - last )) -ge $(( REPEAT * 60 )) ]; then
  echo "ALERTE K'BIO ONE ($(date -u +%FT%TZ)) — $BASE"
  printf ' - %s\n' "${problems[@]}"
  echo "Contrôles : /api/health (3 essais, migrations à jour), /login, certificat. Prochain rappel dans $REPEAT min si la panne dure."
  echo "$now" > "$STATE"
fi
exit 0
