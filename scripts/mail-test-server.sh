#!/usr/bin/env bash
# Serveur IMAP local de TEST (Dovecot, 127.0.0.1:1143, sans TLS) pour les tests du connecteur messagerie.
# Usage : scripts/mail-test-server.sh start|stop|reset   (nécessite dovecot-imapd ; données fictives uniquement)
set -euo pipefail
DIR="${MAIL_TEST_DIR:-/tmp/kbio-mail-test}"
PORT="${MAIL_TEST_IMAP_PORT:-1143}"
case "${1:-start}" in
  stop) [ -f "$DIR/dovecot.conf" ] && doveadm -c "$DIR/dovecot.conf" stop 2>/dev/null || true; exit 0 ;;
  reset) "$0" stop; rm -rf "$DIR"; exec "$0" start ;;
esac
id vmail >/dev/null 2>&1 || useradd -r -M -s /usr/sbin/nologin vmail
mkdir -p "$DIR"/{run,state,mail}
chown -R vmail:vmail "$DIR/mail"
# comptes fictifs : mot de passe en clair UNIQUEMENT pour ce serveur de test
cat > "$DIR/users" <<USERS
tech-test@exemple.test:{PLAIN}Test-imap-2026
cdp-test@exemple.test:{PLAIN}Test-imap-2026
USERS
cat > "$DIR/dovecot.conf" <<CONF
protocols = imap
listen = 127.0.0.1
base_dir = $DIR/run
state_dir = $DIR/state
log_path = $DIR/dovecot.log
ssl = no
disable_plaintext_auth = no
auth_mechanisms = plain login
mail_location = maildir:$DIR/mail/%u
first_valid_uid = 1
passdb {
  driver = passwd-file
  args = scheme=PLAIN username_format=%u $DIR/users
}
userdb {
  driver = static
  args = uid=vmail gid=vmail home=$DIR/mail/%u
}
service imap-login {
  inet_listener imap {
    port = $PORT
  }
  inet_listener imaps {
    port = 0
  }
}
CONF
doveadm -c "$DIR/dovecot.conf" stop 2>/dev/null || true
dovecot -c "$DIR/dovecot.conf"
echo "IMAP de test : 127.0.0.1:$PORT ($DIR)"
