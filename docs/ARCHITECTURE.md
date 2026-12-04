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
