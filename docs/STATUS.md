# STATUS — K'BIO ONE

_Dernière mise à jour : 2026-12-04_

## État des lots
| Lot | État | Notes |
|---|---|---|
| 0 Fondations | ✅ terminé | Stack, migrations, RLS, auth, shell, CI, seed, tests |
| 1 Référentiels / projets / Aujourd'hui | ✅ terminé | Voir détail ci-dessous ; restes listés |
| 2 Business | ⏳ prochain | |
| 3–7 | ⬜ non commencé | Écrans « module prévu au lot N » sans données fictives |

## Lot 0 — livré
- Migration `0001_foundation` : tenants, users, memberships (+ restriction par entité), legal_entities, sessions, invitations, login_attempts, audit_events append-only, fonctions RLS (`app.tenant_ok`, `app.entity_ok`, `app.has_role`), triggers standards.
- Auth intégrée : connexion, verrouillage, invitations (lien à transmettre manuellement), changement d'espace, déconnexion.
- Shell responsive : sidebar repliable, nav mobile, recherche (⌘K, page résultats au lot 1), « + Nouveau », thème clair/sombre/système, FR/EN, bannière hors ligne, états chargement/erreur/404.
- Paramètres : entités juridiques (CRUD + archivage + verrou optimiste), membres (invitation, rôle, désactivation), journal d'audit paginé.
- CI GitHub Actions : lint, typecheck, tests (unit + db), build.

## Lot 1 — livré
- Migration `0002_core` : organizations, contacts, sites, locations (bâtiment/service/salle), projects (+ statuts historisés, transitions contrôlées en base, code auto `ENTITÉ-AAAA-NNN`), project_members (créateur = responsable automatiquement), project_sites, activities (journal ; décisions = `kind='decision'`), milestones (dépendances), actions, risks (criticité générée P×I), reservations (levée réservée aux habilités, preuve obligatoire). Recherche plein texte insensible aux accents (`unaccent`), RLS par périmètre projet (`app.project_ok / project_write_ok / project_manage_ok`).
- Formulaires déclaratifs réutilisables (`src/lib/records/defs.ts` + `RecordForm` + panneau latéral) ; une seule Server Action générique (capacité → Zod → RLS → verrou optimiste).
- Écrans : Ressources (organisations/contacts/sites + emplacements), Projets (liste filtrée/paginée, filtres persistants), fiche projet à onglets (Synthèse, Journal avec saisie rapide et « créer une action », Planning, Actions, Risques & réserves, Équipe ; onglets des lots futurs explicites et masquables selon le modèle), Aujourd'hui (actions priorisées avec motif, faire/reporter/modifier ; projets à surveiller ; jalons 14 j ; réserves bloquantes ; risques critiques ; finance/agenda signalés « non disponible » et non à zéro), Recherche globale.
- Modèles de projet (onglets masqués + jalons types) dans `src/lib/domain/projects.ts`.

## Tests exécutés (2026-12-04, lot 1)
- `npm test` : 48/48 ✅ (unit 22 : permissions, crypto, schémas, transitions, priorisation, recherche ; db 26 : isolation tenant/projet/entité, rôles, réserves, numérotation, audit).
- `npm run test:e2e` (Playwright, Chromium) : 5/5 ✅ — parcours organisation → projet modèle → journal → action → risque → statut → Aujourd'hui → recherche ; technicien/lecteur/autre tenant ; mobile sans débordement ; auth.
- lint ✅ · typecheck ✅ · build ✅.

## Restes connus lot 1 (non bloquants)
- Association projet ↔ sites : en base et affichée, pas encore d'écran d'édition (prévu avec le lot 4 biomédical).
- Favoris et vues enregistrées : non faits (filtres persistants faits) — à ajouter au lot 7 UX.
- Dictée/transcription vocale du journal : lot 6 (IA). Création de tâche Asana : lot 5.
- Les E2E écrivent des données fictives `[FICTIF]` dans la base de dev ; en CI, base dédiée.

## Tests exécutés (2026-12-04, lot 0)
- `npm run test` : unit 11/11 ✅, db 13/13 ✅ (isolation inter-tenant, rôles, entité, colonnes sensibles, audit immuable).
- `npm run lint` ✅ · `npm run typecheck` ✅ · `npm run build` ✅.
- Smoke navigateur (Playwright, manuel) : connexion admin, création d'entité, audit, technicien → 404 sur finance/paramètres, vue mobile, mauvais mot de passe ✅.

## Décisions / hypothèses
- ADR 0001 : auth intégrée au lieu de Supabase Auth (Supabase local impossible dans l'environnement). Réversible.
- Les pages interdites rendent le contenu 404 mais le statut HTTP peut être 200 à cause du streaming (`loading.tsx`) — aucun contenu n'est divulgué ; à revoir au lot 7.
- Messagerie `kbio-conseil.com` hébergée chez Hostinger (pas Google Workspace) : le connecteur Gmail du §5 est à reconsidérer (IMAP/SMTP Hostinger ou comptes Gmail individuels) — à trancher avant le lot 5.

## Blocages
- Vercel / base PostgreSQL de staging : accès non fournis.

## Prochaine tâche
Lot 2 : Business — opportunités (workflow Go/No-Go historisé), appels d'offres, consultations fournisseurs (lots, lignes, demandes de prix), import devis XLSX/PDF avec provenance, comparateur, chiffrage, offres versionnées, conversion idempotente en projet.
