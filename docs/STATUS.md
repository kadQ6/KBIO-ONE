# STATUS — K'BIO ONE

_Dernière mise à jour : 2026-12-04_

## État des lots
| Lot | État | Notes |
|---|---|---|
| 0 Fondations | ✅ terminé (local) | Stack, migrations, RLS, auth, shell, CI, seed, tests |
| 1 Référentiels / projets / Aujourd'hui | ⏳ prochain | |
| 2–7 | ⬜ non commencé | Écrans « module prévu au lot N » sans données fictives |

## Lot 0 — livré
- Migration `0001_foundation` : tenants, users, memberships (+ restriction par entité), legal_entities, sessions, invitations, login_attempts, audit_events append-only, fonctions RLS (`app.tenant_ok`, `app.entity_ok`, `app.has_role`), triggers standards.
- Auth intégrée : connexion, verrouillage, invitations (lien à transmettre manuellement), changement d'espace, déconnexion.
- Shell responsive : sidebar repliable, nav mobile, recherche (⌘K, page résultats au lot 1), « + Nouveau », thème clair/sombre/système, FR/EN, bannière hors ligne, états chargement/erreur/404.
- Paramètres : entités juridiques (CRUD + archivage + verrou optimiste), membres (invitation, rôle, désactivation), journal d'audit paginé.
- CI GitHub Actions : lint, typecheck, tests (unit + db), build.

## Tests exécutés (2026-12-04)
- `npm run test` : unit 11/11 ✅, db 13/13 ✅ (isolation inter-tenant, rôles, entité, colonnes sensibles, audit immuable).
- `npm run lint` ✅ · `npm run typecheck` ✅ · `npm run build` ✅.
- Smoke navigateur (Playwright, manuel) : connexion admin, création d'entité, audit, technicien → 404 sur finance/paramètres, vue mobile, mauvais mot de passe ✅.

## Décisions / hypothèses
- ADR 0001 : auth intégrée au lieu de Supabase Auth (Supabase local impossible dans l'environnement). Réversible.
- Les pages interdites rendent le contenu 404 mais le statut HTTP peut être 200 à cause du streaming (`loading.tsx`) — aucun contenu n'est divulgué ; à revoir au lot 7.
- Messagerie `kbio-conseil.com` hébergée chez Hostinger (pas Google Workspace) : le connecteur Gmail du §5 est à reconsidérer (IMAP/SMTP Hostinger ou comptes Gmail individuels) — à trancher avant le lot 5.

## Blocages
- **Dépôt GitHub** : le compte GitHub n'est pas relié à la session Claude ; le dépôt `kadQ6/kbio-one` doit être créé par l'utilisateur. Code commité localement uniquement.
- Vercel / base PostgreSQL de staging : accès non fournis.

## Prochaine tâche
Lot 1 : organisations, contacts, sites ; projets (+ project_members, RLS projet), journal, actions, risques ; écran Aujourd'hui ; recherche globale.
