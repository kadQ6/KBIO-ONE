# ADR 0001 — Stack et stratégie d'accès aux données

Statut : accepté (lot 0) — révisable.

## Décision
- Next.js 16 (App Router) + TypeScript strict, Tailwind CSS 4, composants maison au style shadcn/ui (le registre shadcn n'étant pas joignable depuis l'environnement de build, les composants sont écrits dans `src/components/ui`).
- PostgreSQL 16, migrations SQL versionnées (`db/migrations/NNNN_nom.sql` + `.down.sql`), runner maison `scripts/migrate-lib.ts`.
- **Une seule stratégie d'accès** : le serveur se connecte avec le rôle propriétaire ; chaque requête utilisateur passe par `withUser()` qui ouvre une transaction, positionne `app.user_id` / `app.tenant_id` puis `SET LOCAL ROLE app_authenticated`. La RLS s'applique donc à toutes les lectures/écritures métier. `withSystem()` (RLS contournée) est réservé à l'authentification, aux migrations/seed et aux jobs.
- Aucun accès base depuis le navigateur ; aucun secret côté client (`server-only`).
- Compatible Supabase : les migrations tournent sur une base Supabase (le rôle `postgres` peut créer `app_authenticated`). Connexion via le pooler en mode *session* ou *transaction* (les `set_config(..., true)` sont locaux à la transaction).

## Auth
Supabase Auth n'a pas pu être exécuté localement (images Docker bloquées par le réseau du conteneur). Choix : authentification intégrée minimale et auditable — mots de passe scrypt, jetons de session opaques (hash SHA-256 en base, cookie httpOnly/SameSite=Lax/Secure en prod), invitations à usage unique (7 jours), verrouillage après 5 échecs/15 min. MFA (TOTP) prévu au lot 7 — livré le 2026-12-12 (migration 0046). Migration vers Supabase Auth possible : remplacer `src/lib/auth/session.ts` en conservant `CurrentUser`.

## Conséquences
- Les tests d'isolation (`tests/db`) tournent contre un vrai PostgreSQL.
- Hébergement cible initial : Vercel (région UE) + PostgreSQL managé UE (Supabase ou autre).
- Révision 2026-12-13 : hébergement réel sur VPS Hostinger (Docker Compose : application, PostgreSQL 16, tâches planifiées) ; Vercel abandonné, projet déconnecté du dépôt et `vercel.json` retiré.
