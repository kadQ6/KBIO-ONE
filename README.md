# K'BIO ONE

Application de pilotage d'entreprise d'ingénierie biomédicale et hospitalière (France / Afrique).
Spécification : `AGENTS.md`. État : `docs/STATUS.md`. Architecture : `docs/ARCHITECTURE.md`.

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
| `npm run db:seed` | Données fictives |
| `scripts/mail-test-server.sh start` | IMAP local de test (Dovecot, 127.0.0.1:1143, comptes fictifs) pour les tests du connecteur messagerie ; ignorés s'il n'est pas lancé |

## Variables d'environnement
Voir `.env.example`. Aucun secret dans le dépôt.

## Déploiement (cible)
Vercel (région UE) + PostgreSQL managé UE. Exécuter `npm run db:migrate` contre la base cible avant de déployer. Aucun déploiement production sans validation.

Messagerie : définir `CONNECTOR_SECRET_KEY` (sinon aucune connexion possible) et, pour la synchronisation planifiée, `CRON_SECRET` + une tâche planifiée appelant `GET /api/cron/mail` avec `Authorization: Bearer $CRON_SECRET` (ex. Vercel Cron, fréquence selon l'offre). Ne jamais définir `MAIL_ALLOW_INSECURE_LOCALHOST` en production.

Assistant IA (Anthropic Claude) : définir `ANTHROPIC_API_KEY` côté serveur (jamais dans le dépôt), puis, en tant qu'administrateur, Paramètres → Assistant IA : autoriser l'envoi de données, activer, fixer le plafond mensuel. Sans ces deux étapes, aucun appel n'est effectué. Ne jamais définir `ANTHROPIC_BASE_URL` en production (réservé au faux serveur de test).
