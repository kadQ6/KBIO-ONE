# Déploiement, exploitation et intégrations

> Aucun déploiement production sans validation explicite.
> **Hébergement en service : VPS Hostinger, auto-hébergé avec Docker (§ 8).** Vercel n'est plus utilisé (2026-12-13) : le projet Vercel
> a été déconnecté du dépôt et `vercel.json` retiré. Les § 1 à 3 décrivent les étapes génériques (base, variables, amorçage) ; sur le VPS,
> le script d'installation du § 8 les exécute.

## 1. Prérequis
| Élément | Choix cible | État |
|---|---|---|
| Hébergement | VPS Hostinger, Docker Compose (`deploy/docker-compose.yml`), voir § 8 | ✅ en service (one.kbio-conseil.com) |
| Base | PostgreSQL 16 dans Docker sur le VPS (volume `kbio-one_db_data`) ; une base managée (≥ 15, `citext`, `unaccent`) reste possible | ✅ en service |
| Pièces / originaux | Stockage objet S3 ou compatible (`STORAGE_DRIVER=s3`) | ✅ adaptateur prêt (testé contre un serveur S3 local) ; ⛔ bucket et identifiants non fournis |
| Messagerie | Hostinger IMAP/SMTP (par utilisateur, dans l'application) | ✅ prêt, non testé sur le serveur réel |
| IA | Anthropic Claude (`ANTHROPIC_API_KEY`) | ✅ prêt, désactivé par défaut, non testé contre l'API réelle |

## 2. Variables (VPS : `deploy/.env`, généré par `install-vps.sh`)
Obligatoires : `DATABASE_URL` (de préférence le rôle applicatif `kbio_app`, voir ci-dessous ; l'application bascule en `app_authenticated` sous RLS, ou `kbio_system` pour les tâches système), `APP_URL`,
`CONNECTOR_SECRET_KEY` (`openssl rand -base64 32`), `CRON_SECRET` (`openssl rand -hex 32`).
Stockage : `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` ; pour un fournisseur compatible `S3_ENDPOINT` (+ `S3_FORCE_PATH_STYLE=1` si requis) ; optionnels `S3_PREFIX`, `S3_SSE=AES256`.
Optionnelles : `SESSION_TTL_HOURS`, `MFA_REQUIRED_ROLES` (recommandé en production : `admin,direction,finance` — à poser **après** que ces personnes ont activé la double authentification depuis « Sécurité du compte », sinon elles seront dirigées vers l'activation à la connexion), `ANTHROPIC_API_KEY`, `AI_MODEL_SIMPLE`, `AI_MODEL_COMPLEX`, `AI_RATE_LIMIT`, `RETENTION_*_DAYS`.
**Interdites en production** : `MAIL_ALLOW_INSECURE_LOCALHOST`, `ANTHROPIC_BASE_URL`, `TEST_DATABASE_URL`.
Perte de `CONNECTOR_SECRET_KEY` = mots de passe de messagerie illisibles (chaque utilisateur se reconnecte) et secrets de double authentification illisibles (un administrateur réinitialise la double authentification de chacun, qui la réactive) ; la conserver dans un coffre.

## 3. Mise en ligne (staging puis production)
1. Créer la base, le rôle propriétaire (`CREATEROLE`) ; `DATABASE_URL=… npm run db:migrate`.
   Rôles de la migration 0034 (lot D, 2026-12-11) : si le propriétaire n'est pas superutilisateur (base managée), un administrateur les crée avant :
   ```sql
   CREATE ROLE kbio_system NOLOGIN BYPASSRLS;  CREATE ROLE kbio_app NOLOGIN NOBYPASSRLS NOINHERIT;
   GRANT kbio_system TO <propriétaire> WITH ADMIN OPTION;  GRANT kbio_app TO <propriétaire> WITH ADMIN OPTION;
   ```
   Puis `DATABASE_URL=<propriétaire> APP_DB_PASSWORD=$(openssl rand -hex 24) npx tsx scripts/app-login.ts` et l'application utilise
   `postgres://kbio_app:<APP_DB_PASSWORD>@…` : ni superutilisateur ni propriétaire, elle ne peut ni contourner la RLS hors des deux rôles prévus, ni modifier le schéma.
2. Staging seulement : `npm run db:seed` (comptes fictifs `*@exemple.test`). **Jamais en production.**
3. Production : amorcer l'espace et son premier administrateur (base vierge, **sans seed**) :
   ```bash
   DATABASE_URL=… APP_URL=https://… npm run db:bootstrap -- --tenant-name "K'BIO" --slug kbio \
     --entity-code KBIO-FR --entity-name "…" --country FR --currency EUR --admin-email prenom.nom@domaine --dry-run
   ```
   Relancer sans `--dry-run`. Le script crée l'espace, la première entité juridique et une **invitation administrateur à usage unique**
   (24 h par défaut, `--invite-hours`) et affiche le lien : le transmettre par un canal sûr ; l'administrateur choisit lui-même son mot de passe
   (aucun mot de passe en ligne de commande ni en base en clair ; seul le haché du jeton est stocké). Refus si un espace existe déjà
   (`--allow-additional-tenant` pour un espace supplémentaire), si l'identifiant est pris, et, en production (`NODE_ENV=production` ou `APP_URL` en https),
   si des données [FICTIF] sont présentes ou si l'adresse est une adresse de démonstration. Opération journalisée (audit, source `bootstrap`).
   Les autres entités et membres se créent ensuite dans Paramètres.
4. Déployer après accord : sur le VPS, `bash /root/kbio-install.sh` (installation ou mise à jour, § 8).
5. Vérifier : `GET /api/health` → `{"status":"ok","db":"ok"}` ; en-têtes (`curl -I`) : CSP, HSTS, X-Frame-Options ; connexion ; 404 réel.
6. Tâches planifiées : service `cron` de `deploy/docker-compose.yml`, qui appelle l'application avec `Authorization: Bearer $CRON_SECRET` :
   `/api/cron/mail` toutes les 15 min, `/api/cron/maintenance` environ une fois par jour (toutes les 96 exécutions).

## 3 bis. Stockage objet
- Bucket **privé** (accès public bloqué), région UE ; versionnage du bucket recommandé (protection contre l'écrasement/suppression).
- Identifiants dédiés limités au bucket : `s3:GetObject`, `s3:PutObject`, `s3:ListBucket` (sauvegarde), `HeadBucket` (santé). Pas de suppression requise.
- Les pièces ne sont jamais exposées par URL du bucket : téléchargement uniquement via l'application (session + RLS). Clé = `espace/sha256` ; intégrité recalculée à chaque lecture.
- Migration des pièces existantes : `npx tsx --conditions=react-server scripts/storage-sync.ts to-s3 storage` (idempotent, relecture vérifiée) ; inverse : `from-s3 <dossier>`.
- `GET /api/health` vérifie aussi le bucket (503 si inaccessible).

## 4. Sauvegarde et restauration
- Sauvegarde : `scripts/backup.sh [dossier]` → `db.dump` (pg_dump custom), `storage.tar.gz` (dossier local, ou bucket rapatrié si `STORAGE_DRIVER=s3`), `SHA256SUMS`. En complément des sauvegardes PITR du fournisseur et du versionnage du bucket.
- Restauration : `scripts/restore.sh <sauvegarde> <url_base_cible_vide> <dossier_pièces_vide | s3>` — empreintes vérifiées, refus si la base cible n'est pas vide ; `s3` renvoie les pièces dans le bucket configuré.
  Les rôles `app_authenticated`, `kbio_system` et `kbio_app` doivent exister sur le serveur cible (migrations 0001 et 0034 ; sinon les créer comme au § 3).
- Vérifié le 2026-12-05 en local : 74 tables (comptages identiques), 231 politiques RLS, droits, triggers et fonctions identiques, pièces identiques, application démarrée sur la base restaurée (santé + connexion E2E).
- Exercice recommandé : restauration trimestrielle sur une base jetable.

## 5. Sécurité en exploitation
- Rétention (purge quotidienne) : tentatives de connexion 30 j, sessions expirées 7 j, invitations expirées/révoquées 90 j, journaux de synchro 180 j. Audit, pièces et données métier jamais purgés automatiquement.
- Secrets uniquement dans les variables d'environnement ; mots de passe de messagerie chiffrés AES-256-GCM en base.
- IA : désactivée par espace tant qu'un administrateur n'a pas autorisé l'envoi de données ; plafond mensuel ; limite par utilisateur.

## 6. Intégrations
| Intégration | État | Ce qu'il faut |
|---|---|---|
| Messagerie IMAP/SMTP (Hostinger) | ✅ réelle (testée contre Dovecot/SMTP locaux) ; essai Hostinger à faire avec `scripts/mail-check.ts` depuis un poste ayant accès à Internet | Identifiants de chaque boîte, saisis par l'utilisateur dans Inbox → Gérer la connexion |
| Anthropic Claude | ✅ réelle via SDK officiel (testée contre un faux serveur local) | `ANTHROPIC_API_KEY` + autorisation admin dans l'application |
| Google Drive / Asana / Google Agenda | 🔗 liens manuels par projet uniquement | Identifiants OAuth / jeton API pour une synchronisation |
| Banque | 📄 import de relevés CSV/XLSX | Pas d'agrégateur bancaire connecté |
| Comptabilité | 📄 export Excel | Pas de connecteur logiciel comptable |
| Stockage objet S3 / compatible | ✅ adaptateur réel (SDK AWS officiel), testé contre un serveur S3 local | Bucket privé UE + identifiants dédiés |

## 7. Blocages avant production
1. Bucket S3 (ou compatible) et identifiants : à créer ; puis migrer les pièces de staging avec `storage-sync.ts`.
2. Préproduction : `deploy/preprod-vps.sh` (§ Préproduction isolée).
3. Essai réel Hostinger et Anthropic par l'utilisateur (identifiants, coût).

## 8. Auto-hébergement sur le VPS Hostinger (one.kbio-conseil.com)
- DNS : l'enregistrement `one` → 187.124.216.88 (VPS) existe déjà ; rien à changer.
- Le VPS héberge d'autres applications derrière le nginx de l'hôte : K'BIO ONE tourne dans Docker (projet `kbio-one` : PostgreSQL, application sur `127.0.0.1:41380`, tâches planifiées), et un **nouveau** site nginx `one.kbio-conseil.com` fait le HTTPS. Aucun autre site n'est modifié.
- Installation / mise à jour, en root sur le VPS :
  ```bash
  curl -fsSL https://raw.githubusercontent.com/kadQ6/KBIO-ONE/main/deploy/install-vps.sh -o /root/kbio-install.sh && bash /root/kbio-install.sh
  ```
  Le script clone le dépôt dans `/opt/kbio-one`, génère les secrets sur le serveur (`deploy/.env`, jamais affichés), demande l'administrateur et la première entité, construit et démarre, ajoute le site nginx (`nginx -t` avant rechargement, retrait automatique en cas d'erreur), obtient le certificat Let's Encrypt et affiche le lien d'invitation administrateur.
- Mise à jour : relancer la même commande. Quand l'application est déjà installée, elle passe par `deploy/update-vps.sh` (lot D, 2026-12-11) :
  sauvegarde complète d'abord (mise à jour annulée si elle échoue), refus s'il reste moins de 5 Go libres, image en service gardée sous `kbio-one:prev-<commit>` (la dernière seulement), cache de construction Docker vidé après réussite,
  construction pendant que l'ancienne version tourne, démarrage, contrôle `/api/health` pendant 3 min (200 et `migrations.up_to_date = true`, sinon retour arrière). En cas d'échec : migrations ajoutées
  annulées (`.down.sql`), code et image précédents remis, redémarrage ; si ce retour échoue, le script affiche la sauvegarde à restaurer
  (jamais de restauration automatique). Dernière version réussie : `deploy/.deployed-commit`.
- Comptes de base (lot D) : le service ponctuel `migrate` (`deploy/migrate.sh`) est le seul à recevoir le mot de passe propriétaire ; il applique
  les migrations, l'amorçage, puis active `kbio_app` avec `APP_DB_PASSWORD` (généré dans `deploy/.env`). L'application se connecte en `kbio_app`
  (non superutilisateur, RLS appliquée). Le lien d'invitation du premier démarrage est dans `docker compose logs migrate`.
- Pièces : volume Docker `kbio-one_files` (pilote local) ; base : volume `kbio-one_db_data`. Sauvegarde automatique (2026-12-07) : `deploy/backup-vps.sh` chaque nuit à 03:20 UTC (`/etc/cron.d/kbio-one-sauvegarde`, journal `/var/log/kbio-one-sauvegarde.log`) → `/var/backups/kbio-one/kbio-one-<date>/` : `db.dump` (pg_dump custom, vérifié par `pg_restore --list`), `storage.tar.gz`, `SHA256SUMS` ; 14 jours gardés (`KBIO_BACKUP_DAYS`). Sauvegarde immédiate : `bash /opt/kbio-one/deploy/backup-vps.sh`. Ces copies restent sur le même disque : prévoir une copie hors serveur.
- Restauration (après accord, application arrêtée) : `cd /opt/kbio-one/deploy && sha256sum -c <dossier>/SHA256SUMS`, `docker compose stop app cron`, `docker compose exec -T db pg_restore -U kbio_owner -d kbio --clean --if-exists --no-owner < <dossier>/db.dump`, `docker compose run --rm --no-deps -T --entrypoint tar app -C /data/storage -xzf - < <dossier>/storage.tar.gz`, puis `docker compose up -d`.
- Le script d'installation exécute toujours la version du dépôt qu'il vient de récupérer (une ancienne copie dans `/root` ne reste plus figée).
- Alerte de sauvegarde (lot D) : `backup-vps.sh` écrit son résultat dans `/var/lib/kbio-one/backup-status.json`, monté en lecture seule dans
  l'application ; les administrateurs voient une alerte dans Aujourd'hui si la dernière sauvegarde a échoué, si la copie hors serveur a échoué,
  si aucune n'a réussi depuis 36 h ou si l'état est introuvable.
- Exercice de restauration (lot D) : `bash /opt/kbio-one/deploy/restore-drill.sh [dossier]` restaure la sauvegarde (la plus récente par défaut)
  dans un conteneur PostgreSQL jetable, sans réseau ni volume, puis compare tables, politiques RLS et migrations à la base en service.
  Ne touche ni à la base en service ni aux pièces. À faire chaque trimestre. Une sauvegarde antérieure à des migrations appliquées depuis est acceptée (verdict détaillé). Exercice sur le serveur le 2026-12-11 : réussi (restauration sans erreur, données identiques).
- Copie hors serveur (lot D) — **désactivée** tant que la destination n'est pas choisie (coût selon le fournisseur) :
  1. `apt-get install -y rclone` puis `rclone config` sur le serveur (destination nommée, ex. `kbio-offsite`, identifiants saisis sur le serveur uniquement) ;
  2. phrase de passe de chiffrement : `openssl rand -base64 48 > /root/.kbio-offsite.pass && chmod 600 /root/.kbio-offsite.pass`, **à copier aussi dans un coffre** (sans elle, les copies sont illisibles) ;
  3. `echo 'KBIO_OFFSITE_REMOTE=kbio-offsite:kbio-one' >> /opt/kbio-one/deploy/.env`.
  Chaque nuit, la sauvegarde est archivée, chiffrée (gpg AES-256), envoyée, sa taille distante vérifiée ; 30 jours gardés (`KBIO_OFFSITE_DAYS`).
  Destination en service depuis le 2026-12-11 : espace SFTP de l'hébergement web Hostinger (machine distincte du VPS, au Royaume-Uni), sans coût supplémentaire.
  L'accès SSH doit rester activé sur cet hébergement (hPanel → Sites web → Avancé → Accès SSH), sinon la copie échoue et l'alerte s'affiche.
  Authentification par clé dédiée (`/root/.ssh/kbio_offsite`, clé publique ajoutée dans hPanel), empreinte du serveur figée
  (`known_hosts_file`), dossier `kbio-one-sauvegardes` hors `public_html`. Seules les copies `kbio-one-*.tar.gpg` de plus de 30 jours sont supprimées.
  Relire une copie : `rclone copy kbio-offsite:kbio-one/<nom>.tar.gpg . && gpg --batch --passphrase-file /root/.kbio-offsite.pass -d <nom>.tar.gpg | tar -xf -`.
- Supervision externe (2026-12-11) : `.github/workflows/supervision.yml`, exécuté par GitHub toutes les heures (minute 23 ; décalages possibles) :
  `/api/health` (200 et `status: ok`, 3 essais ; `migrations.up_to_date` ≠ false), `/login` (200), certificat HTTPS valable plus de 14 jours. Échec ⇒ exécution en échec
  ⇒ e-mail GitHub (réglage : github.com → Settings → Notifications → Actions → e-mail, « échecs seulement »). Lancement manuel et test
  d'alerte : onglet Actions → Supervision → « Run workflow » (champ adresse). GitHub suspend les tâches planifiées d'un dépôt public
  sans activité pendant 60 jours : réactiver depuis l'onglet Actions si besoin.

## Consolidation (2026-12-12)
### Double authentification
1. Chaque administrateur, membre de la direction et de la finance l'active : menu utilisateur → « Sécurité du compte » (application d'authentification, codes de secours à conserver hors ligne).
2. Une fois tous activés : `echo 'MFA_REQUIRED_ROLES=admin,direction,finance' >> /opt/kbio-one/deploy/.env` puis relancer la mise à jour (`bash /root/kbio-install.sh`). Un rôle concerné sans MFA est alors dirigé vers l'activation à la connexion.
3. Appareil perdu : un administrateur réinitialise depuis Paramètres → Membres (colonne « Double auth. »).

### Exercice de restauration depuis la copie hors serveur réelle
`bash /opt/kbio-one/deploy/restore-drill.sh --offsite` : télécharge la copie chiffrée la plus récente de la destination hors serveur, la déchiffre avec `/root/.kbio-offsite.pass`, vérifie les empreintes et l'archive des pièces, restaure la base dans un conteneur jetable et la compare à la base en service. Dossier temporaire et conteneur supprimés à la fin ; rien n'est modifié en production. Une copie précise : `--offsite kbio-one-<date>.tar.gpg`.
Vérifié ici (sans Docker) : téléchargement, déchiffrement, extraction, empreintes et nettoyage sur une copie chiffrée comme le fait `backup-vps.sh`. **Reste à exécuter sur le serveur** (étape de restauration en conteneur).

### Supervision indépendante
La supervision par GitHub Actions n'est pas fiable : une seule exécution planifiée en ~19 h au lieu d'une par heure (GitHub ne garantit pas les tâches planifiées). Supervision recommandée, sur une machine distincte et sans coût : la tâche planifiée de l'hébergement web Hostinger (déjà utilisé pour la copie hors serveur).
1. Copier le script sur l'hébergement : `scp -i /root/.ssh/kbio_offsite -P <port> /opt/kbio-one/deploy/supervision-externe.sh <compte>@<hôte>:kbio-supervision.sh` (mêmes paramètres que la copie hors serveur).
2. hPanel → Sites web → Avancé → Tâches Cron : commande `bash $HOME/kbio-supervision.sh`, toutes les 10 minutes, e-mail de sortie vers l'adresse d'alerte.
3. Le script n'écrit rien tant que tout va bien ; panne ⇒ e-mail (rappel toutes les 60 min), puis e-mail de rétablissement. Contrôles : `/api/health` (3 essais, migrations à jour), `/login`, certificat > 14 jours.
4. Test d'alerte : exécuter une fois `KBIO_SUP_URL=https://one.kbio-conseil.com.invalid bash $HOME/kbio-supervision.sh` (doit écrire une alerte), puis `rm $HOME/.kbio-supervision.state`.
La supervision GitHub reste en complément.

### Préproduction isolée
`bash /opt/kbio-one/deploy/preprod-vps.sh [branche]` : copie séparée du code (`/opt/kbio-preprod`), projet Docker `kbio-preprod` (réseau, volumes, image et secrets propres), **aucune tâche planifiée**, écoute `127.0.0.1:41381` seulement (pas de site public). Données **fictives** par défaut (mot de passe des comptes `*@exemple.test` dans `/opt/kbio-preprod/deploy/.env.preprod`).
Option `--copie-prod` (confirmation « COPIER ») : dernière sauvegarde de production restaurée puis assainie (sessions, secrets de messagerie, double authentification, invitations, brouillons d'e-mail supprimés ou coupés ; clé de chiffrement différente : aucun envoi possible) ; les migrations du code testé sont rejouées — c'est une répétition de la mise à jour. Données réelles : accès réservé.
Accès : `ssh -L 41381:127.0.0.1:41381 root@<vps>` puis http://localhost:41381. Arrêt : `--arret` ; suppression complète : `--suppression`.
Non exécuté depuis ici (pas de Docker dans l'environnement de développement) ; assainissement SQL vérifié sur la base de développement.

## Passage du dépôt en privé (préparé le 2026-12-11)
Ordre à suivre, sans interruption du service :
1. Sur le VPS, en root : `bash /opt/kbio-one/deploy/setup-deploy-key.sh`. Il crée `/root/.ssh/kbio_deploy` (clé dédiée, jamais affichée),
   fige l'empreinte de github.com (arrêt sans rien modifier si elle diffère de celle publiée par GitHub) et affiche la clé **publique**.
2. GitHub → kadQ6/KBIO-ONE → Settings → Deploy keys → Add deploy key : coller la clé publique, **sans** « Allow write access ».
3. Relancer `bash /opt/kbio-one/deploy/setup-deploy-key.sh` : l'accès est vérifié, puis la copie `/opt/kbio-one` passe sur
   `git@github.com:kadQ6/KBIO-ONE.git` (`core.sshCommand` de la copie). Tant que la clé n'est pas acceptée, rien n'est changé.
4. GitHub → Settings → General → Danger Zone → Change visibility → Private.
5. Mises à jour inchangées : `bash /root/kbio-install.sh` (la copie locale récupère le code par la clé, puis exécute la version du dépôt).
   Le téléchargement par `raw.githubusercontent.com` ne fonctionne plus en privé : garder `/root/kbio-install.sh` sur le serveur.
Retour en arrière : rendre le dépôt public ; la copie SSH continue de fonctionner (ou `git -C /opt/kbio-one remote set-url origin https://github.com/kadQ6/KBIO-ONE.git`).

**Coût GitHub Actions en privé** (gratuit tant que le dépôt est public) : le forfait gratuit d'un compte personnel inclut un quota mensuel
de minutes pour les dépôts privés (2 000 min au 2026-12-11, à vérifier dans Settings → Billing). Consommation mesurée :
- CI : 6 à 8 min par push sur `main` (≈ 25 pushes certains jours de livraison ⇒ ≈ 200 min/jour) — **poste principal** ;
- supervision : passée de toutes les 15 min (≈ 2 900 min/mois, au-delà du quota à elle seule) à toutes les heures (≈ 720 min/mois).
Constat : aucune exécution planifiée de la supervision n'avait eu lieu 3 h après son ajout (seuls les lancements manuels figurent) ;
GitHub ne garantit pas les tâches planifiées. Recommandation : supervision externe dédiée (contrôle HTTP de `/api/health` toutes les
1 à 5 min, alerte e-mail), qui ne consomme aucune minute ; puis désactiver la tâche planifiée GitHub (garder le lancement manuel).
Pour la CI en privé : regrouper les pushes, ou limiter l'E2E complet aux pushes sur `main` et aux demandes de fusion.


## Audit et corrections (2026-12-12)
- Migrations **0047** (défi MFA lié à une invitation) et **0048** (verrous financiers, vue TVA avec avoirs) : appliquées automatiquement par la mise à jour (`bash /root/kbio-install.sh`), réversibles (`.down.sql`). La migration 0048 rattache les avoirs existants à la commande de leur facture (ligne par ligne ; une période close refuse sans bloquer).
- **nginx** : le script d'installation ajoute `server_tokens off` et `proxy_set_header X-Real-IP $remote_addr` au **seul** fichier `/etc/nginx/sites-available/one.kbio-conseil.com`, vérifie avec `nginx -t`, recharge, et restaure le fichier en cas de refus. Aucun autre site touché.
- **CSP** : posée par `src/proxy.ts` avec un nonce par requête (les en-têtes statiques de `next.config.ts` ne la contiennent plus). Les documents servis gardent leur politique « bac à sable ».
