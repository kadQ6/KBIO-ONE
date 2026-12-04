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

## Variables d'environnement
Voir `.env.example`. Aucun secret dans le dépôt. `STORAGE_DIR` : dossier des originaux importés (devis) ; à remplacer par un stockage objet privé en production.

## Déploiement (cible)
Vercel (région UE) + PostgreSQL managé UE. Exécuter `npm run db:migrate` contre la base cible avant de déployer. Aucun déploiement production sans validation.
