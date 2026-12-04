# Architecture K'BIO ONE

Monolithe modulaire Next.js. Voir les ADR dans `docs/adr/`.

## Arborescence
```
db/migrations/        SQL versionné (+ .down.sql)
scripts/              migrate, reset, seed (données fictives)
messages/             i18n fr (défaut) / en
src/app/(auth)/       connexion, invitation
src/app/(app)/        écrans authentifiés (shell : sidebar, topbar, nav mobile)
src/components/       ui/ (primitives), shell/
src/lib/db/           pool + withUser / withSystem
src/lib/auth/         crypto, sessions, permissions, gardes
src/lib/actions/      Server Actions (validation Zod + capacité + RLS)
src/lib/validation/   schémas Zod partagés
src/lib/domain/       règles métier pures (priorisation, transitions, calculs Business)
src/lib/import/       extraction de devis XLSX/CSV
src/lib/storage/      adaptateur de stockage privé des originaux
src/lib/export/       exports XLSX
src/app/api/          téléchargements (documents, exports) contrôlés par RLS
tests/db/             tests d'intégration PostgreSQL (RLS, audit)
```

## Contrats
1. **Accès données** : toute requête métier passe par `dbAsCurrentUser()` / `withUser()`. `withSystem()` est interdit dans les pages et actions métier.
2. **Server Action** : `requireCapability()` → `safeParse` Zod → écriture sous RLS → `revalidatePath` → `ActionState` (clés i18n, jamais de message technique).
3. **Pages** : `requirePage(capability)` → 404 si non autorisé.
4. **Montants** : `NUMERIC` en base, renvoyés en `string` par le driver (pas de float) — calculs via bibliothèque décimale (lot 3).
5. **Dates** : `date` pour les dates métier, `timestamptz` UTC pour les horodatages ; affichage fuseau Europe/Paris par défaut (configurable).
6. **Modules non livrés** : écran `PendingModule` explicite, aucune donnée fictive.
7. **Menu « + Nouveau »** : uniquement des parcours réellement implémentés (`NEW_ITEMS`).
8. **Enregistrements simples** : déclarés dans `src/lib/records/defs.ts` (table, capacité, schéma Zod, champs). Formulaire `RecordForm`, panneaux `CreateRecordButton` / `EditRecordTrigger`, action `saveRecordAction(kind)`. Ajouter un type = une entrée + migrations + libellés i18n `fields.*`.
9. **Listes** : `FilterBar` (GET, filtres persistés en localStorage), `DataTable` (colonnes secondaires masquées sur mobile), `Pagination` (LIMIT n+1).
10. **Périmètre projet (RLS)** : lecteurs globaux = admin/direction/finance/lecture (dans leurs entités) ; autres rôles = responsable ou membre. Écriture : `project_write_ok` (non observateur) ; gestion (fiche, statut, équipe, levée de réserve) : `project_manage_ok`.
11. **Insertions** : l'id est généré côté serveur (`randomUUID`) ; pas de `RETURNING` dépendant de la policy SELECT.
12. **Recherche** : colonnes `search tsvector` générées (`app.norm` = lower+unaccent), requêtes préfixées via `toPrefixQuery` ; chaque sous-requête reste sous RLS.

13. **Montants et taux** : jamais de `number` JS vers une colonne `NUMERIC` (le driver le refuse) — toujours une chaîne décimale ; calculs via `decimal.js` (`src/lib/domain/business.ts`), formules identiques aux fonctions SQL quand la base calcule aussi (totaux d'offre).
14. **Business** : voir ADR 0004 (périmètre par entité, tables filles à clés composites, workflow SQL, versions d'offre immuables, conversion idempotente).
15. **Fichiers** : dépôt → empreinte → stockage `<tenant>/<sha256>` → ligne `documents` ; lecture uniquement via route RLS. Toute extraction est une proposition (aperçu) et est recalculée côté serveur à la validation.

## Tests
- `tests/db` : intégration PostgreSQL (base de test réinitialisée).
- `tests/e2e` : Playwright (`npm run test:e2e`, base migrée + seed + build). En local hors Playwright standard : `PW_CHROMIUM_PATH=/chemin/chrome`.
