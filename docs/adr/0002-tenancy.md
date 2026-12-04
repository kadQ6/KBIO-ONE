# ADR 0002 — Multi-tenant, entités juridiques, rôles

- `tenant` = groupe/espace isolé. Aucune relation inter-tenant ; toutes les tables métier portent `tenant_id`, contrôlé par RLS (`app.tenant_ok`). `tenant_id` est immuable (trigger).
- `legal_entities` appartiennent à un tenant ; un membre peut être restreint à certaines entités (`membership_entities`, vide = toutes) via `app.entity_ok`.
- Rôles par tenant : admin, direction, chef_projet, technicien, finance, lecture. Matrice applicative dans `src/lib/auth/permissions.ts` ; la RLS est la barrière finale.
- Accès projet (`project_members`) : introduit au lot 1.
- Colonnes standards : `id uuid`, `tenant_id`, `created_at`, `updated_at`, `created_by`, `version` ; triggers `app.install_standard_triggers()` (horodatage, version, audit).
- Concurrence optimiste : les mises à jour filtrent sur `version` ; 0 ligne = conflit signalé à l'utilisateur.
- Audit append-only : `audit_events` (diff avant/après, acteur, source), mutation interdite par trigger même pour le propriétaire.
