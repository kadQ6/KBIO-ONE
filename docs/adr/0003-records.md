# ADR 0003 — Enregistrements déclaratifs et périmètre projet

- Les entités CRUD simples sont décrites une seule fois (schéma Zod + champs) et servies par un formulaire et une Server Action génériques : moins de code, comportements homogènes (validation, erreurs, verrou optimiste, audit).
- Les décisions projet sont des entrées de journal `kind = 'decision'` (pas de table `decisions` séparée) : une seule saisie, filtrable. Réversible par migration si un besoin propre apparaît.
- Les transitions de statut projet sont définies en SQL (`app.project_transition_ok`, source de vérité) et miroir TS pour l'UI, avec test de couverture.
- Les modèles de projet sont du code paramétrable (`PROJECT_TEMPLATES`) en attendant le référentiel configurable du lot Ressources (§4.6) ; aucun fork par type.
