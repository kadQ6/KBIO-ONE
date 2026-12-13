# K'BIO ONE

Application de pilotage d'entreprise d'ingénierie biomédicale et hospitalière (France / Afrique).
Spécification : `AGENTS.md`. État : `docs/STATUS.md`. Architecture : `docs/ARCHITECTURE.md`.
Guide utilisateur : `docs/GUIDE.md`. Droits : `docs/PERMISSIONS.md`. Déploiement, sauvegarde, intégrations et blocages : `docs/DEPLOYMENT.md`.

## Prérequis
- Node.js ≥ 22, PostgreSQL ≥ 15.

## Installation locale
```bash
npm install
cp .env.example .env   # renseigner DATABASE_URL et TEST_DATABASE_URL
```
Créer les bases (exemple) :
```sql
CREATE ROLE kbio_owner LOGIN PASSWORD '...' CREATEROLE;
CREATE DATABASE kbio_dev OWNER kbio_owner;
CREATE DATABASE kbio_test OWNER kbio_owner;
```
```bash
npm run db:migrate
npm run db:seed      # données FICTIVES : comptes *@exemple.test
npm run dev          # http://localhost:3000
```

## Commandes
| Commande | Rôle |
|---|---|
| `npm run dev` / `build` / `start` | Développement, build, production |
| `npm run lint` / `typecheck` | Qualité |
| `npm test` | Tests unitaires + intégration PostgreSQL (`TEST_DATABASE_URL`, base réinitialisée) |
| `npm run db:migrate` / `db:rollback` | Migrations (montée / annulation de la dernière) |
| `npm run db:reset` | Recrée le schéma (refusé en production) |
| `npm run db:seed` | Données fictives (jamais en production) |
| `npm run db:bootstrap -- …` | Production : premier espace + invitation administrateur (voir `docs/DEPLOYMENT.md`) |
| `scripts/backup.sh` / `scripts/restore.sh` | Sauvegarde (base + pièces + empreintes) / restauration vers une cible vide |
| `node scripts/s3-test-server.mjs [port]` | Serveur S3 local de test (bucket `kbio-test`, identifiants `S3RVER`) |
| `npx tsx --conditions=react-server scripts/storage-sync.ts to-s3\|from-s3 <dossier>` | Migration / rapatriement des pièces entre local et S3 |
| `npx tsx --conditions=react-server scripts/mail-check.ts --email …` | Essai réel d'une boîte IMAP/SMTP (Hostinger par défaut), lecture seule, mot de passe demandé sans écho |
| `npx tsx --conditions=react-server scripts/ai-check.ts --yes` | Essai RÉEL de l'IA (facturé) sur l'espace démo [FICTIF] : synthèse, assistant à outils, extraction ; paramètres IA restaurés |
| `npm run test:e2e` | Recettes Playwright (build + seed requis), dont accessibilité axe-core |
| `scripts/mail-test-server.sh start` | IMAP local de test (Dovecot, 127.0.0.1:1143, comptes fictifs) pour les tests du connecteur messagerie ; ignorés s'il n'est pas lancé |

## Variables d'environnement
Voir `.env.example`. Aucun secret dans le dépôt.

## Déploiement
Voir `docs/DEPLOYMENT.md` (VPS Hostinger auto-hébergé avec Docker Compose, `deploy/` ; variables, tâches planifiées (service `cron`), sauvegarde/restauration, supervision). Aucun déploiement production sans validation.

Messagerie : `CONNECTOR_SECRET_KEY` requis ; synchronisation planifiée via `/api/cron/mail` (`CRON_SECRET`). Ne jamais définir `MAIL_ALLOW_INSECURE_LOCALHOST` ni `ANTHROPIC_BASE_URL` en production.

Assistant IA (Anthropic Claude) : `ANTHROPIC_API_KEY` côté serveur, puis Paramètres → Assistant IA (autorisation d'envoi de données + activation). Sans ces deux étapes, aucun appel n'est effectué.
