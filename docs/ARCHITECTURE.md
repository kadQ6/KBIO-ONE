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
src/lib/domain/       règles métier pures et testées (money, comparison, costing, quote-import, business, projects)
src/lib/queries/      chargeurs partagés sous RLS (options, recherche, comparatif)
src/lib/ai/            garde-fous purs (guard), accès fournisseur journalisé (client), assistant/synthèse/extraction (features)
src/lib/reporting/     rapport projet déterministe et sourcé (report) + chargement sous RLS (load)
src/lib/storage.ts    stockage privé des originaux (adaptateur local, clé tenant/sha256)
src/lib/spreadsheet.ts lecture XLSX/CSV, génération XLSX
tests/db/             tests d'intégration PostgreSQL (RLS, audit)
tests/fake-anthropic.ts faux serveur local de l'API Messages (tests db et E2E, aucun appel réel)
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

13. **Montants & devises** : `decimal.js` partout ; jamais d'addition entre devises sans taux daté (`findRate`, direct ou inverse, dernier taux ≤ date) ; sinon « taux manquant » affiché, pas de total. Valeurs NUMERIC envoyées au driver en `string` (postgres.js n'a pas de sérialiseur numeric).
14. **Fichiers importés** : extension + signature binaire vérifiées, 20 Mo max, dédoublonnage SHA-256 par tenant, original conservé et téléchargeable via `/documents/[id]` (RLS). Un même document n'est importé qu'une fois par opportunité (index unique).
15. **Import de devis** : deux étapes (aperçu avec mapping corrigeable → création) ; chaque ligne garde sa provenance (fichier, feuille, ligne) et un indice de confiance. PDF : original conservé, extraction au lot 6.
16. **Comparateur** : rapprochement par référence (validé) puis suggestions par similarité (à valider par un humain) ; seuls les rapprochements validés entrent dans les totaux et le meilleur prix. Brouillon de négociation = texte à copier, jamais envoyé.
17. **Offres** : versions numérotées ; une version validée est immuable (triggers) ; totaux recalculés côté serveur à la validation. Conversion opportunité → projet par `app.convert_opportunity` (verrou `FOR UPDATE`, idempotente, statut gelé ensuite).
18. **Finances** : coûts/budget/marge en HT, trésorerie/créances/dettes en TTC. Engagé par commande = max(commandé, facturé) ; encouru = max(reçu, facturé) ; factures hors commande et notes de frais approuvées comptées une fois ; un paiement n'ajoute jamais de coût. Coût final = encouru + max(engagé − encouru, 0) + max(budget − engagé, 0). Calculs uniquement dans `src/lib/domain/finance.ts`.
19. **Taux sur pièces** : `resolveFx` (server-only) au moment de l'écriture ; taux conservé tant que devise et date ne changent pas ; absence de taux = erreur `FXMISS`, jamais de conversion implicite.
20. **Exception RLS** : `app.project_source_offer(p)` (SECURITY DEFINER, gardée par `app.fin_read`) expose à la finance l'offre validée d'un projet pour initialiser le budget, sans ouvrir la lecture Business.
21. **Clôtures** : triggers `period_guard` sur les dates métier ; table `period_closures` sans UPDATE/DELETE.
22. **Décisions d'intervention** : résultat technique, validation qualité (`project_manage_ok`) et autorisation clinique sont trois champs distincts, contrôlés par le trigger `intervention_guard` ; après validation seuls les champs d'autorisation changent ; les éléments enfants sont verrouillés (`intervention_child_guard`). Aucune décision n'est automatique ; aucun seuil de mesure sans source.
23. **Synchronisation terrain** : brouillon identifié par `client_uuid` (unique par tenant) + `payload_hash` (SHA-256 de `stableStringify`) ; même uuid/même hash → doublon sans effet, hash différent → conflit (rien n'est écrasé). Photos envoyées ensuite, idempotentes (SHA du document).
24. **Service worker** (`public/sw.js`) : statiques versionnés en cache d'abord ; seule `/field` est mise en cache (réseau d'abord) ; cache supprimé si redirection (session expirée) et à l'affichage de la connexion. Les données restent dans IndexedDB, filtrées par utilisateur.
25. **PV** : PDF généré côté serveur (pdf-lib), stocké comme document `pv_intervention`, numéroté par intervention (`intervention_reports`), filigrane « BROUILLON — NON VALIDÉ » tant que non validé. La policy `documents_select` ouvre aussi les documents référencés par PV, photos et documents d'équipement, ainsi que les justificatifs de notes de frais (migration 0035) (RLS du parent).
26. **Connecteurs** : configuration non secrète dans `connections` (une par utilisateur), secret chiffré AES-256-GCM (`CONNECTOR_SECRET_KEY`) dans `connection_secrets`, lisible uniquement par le serveur (accès système) ; statut = résultat du dernier test/passage réel ; chaque opération journalisée dans `sync_jobs` ; seules les erreurs réseau sont réessayées. Passage planifié exécuté sous l'identité du propriétaire (RLS).
27. **K'Inbox** : idempotence par `(propriétaire, SHA-256)` et `(connexion, Message-ID)` ; suggestions déterministes (`src/lib/domain/inbox.ts`), jamais appliquées sans validation ; élément privé jusqu'au rattachement puis visible dans le périmètre du projet (RLS) avec ses pièces ; contenu externe traité comme donnée non fiable (texte brut, jamais interprété).
28. **Emails sortants** : brouillon → confirmation → verrou `envoi` (UPDATE conditionnel) → `envoye`/`echec` ; contenu figé dès l'envoi (trigger) ; pas de réessai automatique.
29. **IA — portes d'accès** : aucun appel sans `ANTHROPIC_API_KEY` + `ai_settings.data_consent` (admin, horodaté, trigger) + `enabled` + plafond mensuel (`app.ai_month_tokens`). Retrait de l'autorisation ⇒ IA désactivée (trigger). Tout passe par `startAi()` ; chaque appel (ok/erreur/refus/bloqué) est inscrit dans `ai_runs` (ajout seul : modèle, jetons, cache, coût estimé, outils, sources).
30. **IA — données** : outils métier typés en lecture seule exécutés sous `withUser` (RLS + capacité, ex. finances) ; chiffres issus des fonctions déterministes (`buildReport`, `projectFinance`) ; textes envoyés passés par `redact()` (emails, téléphones, IBAN) ; contenu externe encadré par `untrusted()` + règle système ; citations `[Sn]` contrôlées par `checkCitations()` (inconnues neutralisées).
31. **IA — mutations** : l'assistant ne crée rien ; `proposer_action` renvoie une proposition (diff affiché) que l'utilisateur confirme (`applyProposalAction`, RLS + audit). L'extraction documentaire est stockée comme proposition (`inbox_items.ai_extraction`) avec contrôles déterministes (codes projet existants, montants numériques), jamais appliquée.
32. **IA — modèles** : simple (`claude-haiku-5-5`, effort low) pour les synthèses ; avancé (`claude-opus-5-5`, effort medium, repli serveur en cas de refus) pour l'assistant et l'extraction (sortie structurée Zod). Cache de prompt (règles système stables, date dans le message), `max_tokens` bornés, 6 tours d'outils max, question ≤ 2000 caractères, document ≤ 15 Mo.
33. **Rapports projet** : instantané JSON calculé sans IA (`project_reports.content`), chaque élément = source (type, id, date) ; données manquantes listées ; synthèse IA facultative séparée et étiquetée ; validation ⇒ figé (trigger). `/go/[kind]/[id]` ouvre la source sous RLS.

34. **Sécurité HTTP** (`next.config.ts`) : CSP stricte (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, pas d'`unsafe-eval` en production), HSTS en production, COOP, nosniff, Referrer-Policy, Permissions-Policy. Téléchargements de pièces : `attachment` + CSP `sandbox` + `no-store`. Pas de `loading.tsx` au niveau des pages protégées : `notFound()` renvoie un vrai 404.
35. **Tâches planifiées** : `/api/cron/*` protégées par `cronAuthorized()` (`Bearer $CRON_SECRET`, ≥ 16 caractères, comparaison à temps constant ; refus si non configuré). `maintenance` purge uniquement les données techniques expirées (`retention()` : tentatives de connexion, sessions expirées, invitations, journaux de synchro) ; jamais l'audit, les pièces ni les données métier.
36. **Limites** : verrouillage de connexion (lot 0), plafond mensuel IA par espace + limite de débit IA par utilisateur (`AI_RATE_LIMIT` appels / 10 min, défaut 20, erreur `rate` sans appel au fournisseur).
37. **Sauvegarde / restauration** : `scripts/backup.sh` (pg_dump custom + archive des pièces + SHA-256), `scripts/restore.sh` (empreintes vérifiées, cible explicite et vide obligatoire). Restauration réelle vérifiée (comptages, politiques RLS, droits, triggers, connexion applicative).
38. **Favoris / vues enregistrées** : préférences personnelles (`favorites`, `saved_views`, RLS auteur + espace). Lecture des favoris par jointure sous RLS (`loadFavorites`) : aucun accès élargi ; l'action vérifie que la cible est visible avant d'ajouter. Requête de vue normalisée (`normalizeViewQuery`). `FilterBar` porte les vues de chaque liste (clé = `persistKey`).
39. **Stockage des pièces** (`src/lib/storage.ts`) : interface unique `putObject`/`getObject`, adressage par contenu (`espace/sha256`), pilote `local` ou `s3` (`@aws-sdk/client-s3`, endpoint configurable pour les compatibles, MD5 envoyé, SSE optionnel, 3 essais). Intégrité vérifiée à chaque lecture. Aucune URL présignée : tout téléchargement passe par l'application (RLS). `checkStorage()` alimente `/api/health`. `scripts/storage-sync.ts` migre/sauvegarde entre local et bucket.
40. **Numérotation légale des factures clients** (migration 0025) : attribuée par le déclencheur `app.invoice_guard` à la validation, jamais à la saisie. Compteur `invoice_sequences` (entité × série FA/AV × année d'émission) incrémenté par `INSERT … ON CONFLICT DO UPDATE` dans la transaction de validation : verrou de ligne (validations concurrentes sérialisées) et retour arrière en cas d'échec, donc ni trou ni doublon ; un numéro déjà porté par une facture client est sauté. À la migration, les compteurs repartent du plus grand numéro existant au format légal. Brouillon : `PROV-xxxxxxxx` ou référence saisie, conservée dans `draft_number`. Compteurs en lecture seule (admin/direction/finance). Factures fournisseurs : numéro du fournisseur, obligatoire.

41. **Paie détaillée** (migration 0026) : `payroll_lines` (entité recopiée de la paie par déclencheur, `total_cost` calculé, unicité paie × personne ; `app.payroll_line_guard` : salarié de l'entité de la paie) et `invoice_people` (une personne externe par facture fournisseur ; garde : ni facture client, ni salarié). RLS identique à la paie (`app.hr_admin` en lecture, admin/finance en écriture). Une facture validée restant immuable, le rattachement consultant est une table à part. Répartition par projet calculée (`splitPayrollByProject`, `src/lib/domain/payroll.ts`) à partir des affectations RH du mois : arrondi au centime, reste hors projet, devises séparées.
42. **TVA récupérable des notes de frais** (migration 0027) : `vat_recoveries` porte soit `invoice_id` soit `expense_id` (contrainte : exactement un ; unicité par pièce). Garde : facture fournisseur validée avec TVA, ou note de frais approuvée/remboursée avec TVA ; date de récupération ≥ date de la pièce. RLS par le projet de la pièce (`app.vat_recovery_project`). Vue `vat_items` (`security_invoker` : RLS des tables sources) = factures et notes éligibles avec leur suivi ; lue en CTE matérialisée avant la jointure aux projets (sinon plan dégradé sous RLS : 11 s → 0,5 s).
## Tests
- `tests/db` : intégration PostgreSQL (base de test réinitialisée).
- Accessibilité : `tests/e2e/lot7.spec.ts` (axe-core, WCAG 2.1 AA, aucune violation grave/critique sur les pages clés).
- `tests/e2e` : Playwright (`npm run test:e2e`, base migrée + seed + build). En local hors Playwright standard : `PW_CHROMIUM_PATH=/chemin/chrome`.

## GMAO par projet
- Base GMAO = projet : `equipment.project_id` (unique), transferts tracés par trigger. Calculs purs dans `src/lib/domain/gmao.ts` (planning, indicateurs), requêtes `src/lib/queries/gmao.ts`, actions `src/lib/actions/gmao.ts`, page `/biomedical/bases/[id]`.
- Demandes/OT : transitions miroir `WO_TRANSITIONS` ↔ `app.work_order_guard` ; l'état de l'équipement suit les pannes.
- Référentiels (0012) : techniciens/protocoles gérés par le responsable de la base (`project_manage_ok`) ; instruments `tools` en base ou communs (`project_id` NULL). Les éléments d'intervention (intervenants, checklists, résultats, instruments) passent par `app.intervention_child_guard`. Checklist = copie figée du protocole (`startChecklistAction`) ; critères non modifiables (`app.checklist_result_guard`) ; complétude contrôlée au passage terminée/validée. Validité ECME : `toolValidity` (client) ↔ `app.intervention_tool_guard` (base). Main-d'œuvre : `labourOf`.
- Logistique (0013) : magasin = `stock_movements.project_id` (NULL = central) ; `app.stock_guard` (SECURITY DEFINER) contrôle le niveau par magasin ; transferts appariés (`transferStockAction`, contrainte différée `app.stock_transfer_check`). Valorisation au coût moyen pondéré des entrées valorisées de la base (`weightedCost`, SQL dans `loadStock`/`loadBudget`). Atelier : `WORKSHOP_TRANSITIONS` ↔ `app.workshop_guard`. Dates de la base (objets `Date`) : toujours passer par `isoDay` avant comparaison.
- Documentation (0014) : `model_documents.model_key` généré ↔ `app.model_key(fabricant, modèle)` ↔ `modelKey` (TS). Indicateurs complémentaires : `computeExtraKpis` + `allocateCosts` (domaine), `loadExtraIndicators` (requêtes).

## RH projets
- Tables `hr_people`, `hr_cost_rates`, `hr_allocations` (0015). Calculs purs `src/lib/domain/hr.ts` (`monthsBetween`, `rateAt`, `projectHrCost`), requêtes `src/lib/queries/hr.ts`, actions `src/lib/actions/hr.ts` (`allocateAction` : un enregistrement par mois, upsert, tout ou rien), pages `/resources?tab=hr` et `/resources/hr/[id]`.
- Contrôles en base : `app.hr_allocation_guard` (SECURITY DEFINER : voit les affectations hors périmètre de l'auteur pour le total ≤ 100 %). Coût agrégé sans détail individuel : `app.project_hr_costs(uuid[])` (SECURITY DEFINER, filtre `hr_read` + `project_ok`) ; conversion devise en TS (`findRate`, comme le reste de la finance).
- Intégration finance : `loadFinance` passe `hr` (engagé / encouru en devise projet) à `projectFinance` et expose `hrDetail` ; `loadMonthly` ajoute le coût RH par mois.
- Équipes (0016) : `hr_absences`, `hr_missions` ; `app.hr_mission_guard` (SECURITY DEFINER, chevauchement tous projets). Disponibilité calculée en TS (`monthAvailability`, `missionConflicts`, `overlapDays`) à partir de `loadPeople` (absences et missions du mois en JSON) ; `loadMissions` pour la liste.

## Autorisation d'exploitation
- `app.intervention_guard` (réécrit en 0017) : autoriser / refuser = décision humaine habilitée ; « suspendue » posée uniquement par `app.reservation_suspend` (trigger AFTER sur `reservations`, SECURITY DEFINER, drapeau de transaction `app.auto_suspend`) ; ré-autorisation contrôlée par `app.blocking_reservations`.
- Réservations de pièces (0018) : `app.part_reservation_guard` (disponible du magasin), `app.reserved_qty`, `app.stock_guard` (réécrit : protège les réservations des autres), `app.stock_consume_reservation` (imputation), `app.intervention_release_reservations` (libération à la validation / annulation).
- Lignes de facture (0019) : `invoice_lines` (montants générés), `app.invoice_line_guard` (brouillon seulement, ligne de commande de la même commande), `app.invoice_line_totals` + `app.invoice_totals` (en-tête = somme des lignes dès qu'il y en a) ; RLS `fin_read` / `fin_write` via `app.invoice_project`. Rapprochement ligne ↔ commande : `poLineMatch` (src/lib/domain/finance.ts).

## Formulaires
- Formulaires à action (`useActionState`) : soumission via `submitKeepingValues` (`src/lib/form.ts`) pour éviter la réinitialisation automatique de React 19 en cas d'erreur.
- Paie (0022) : `payroll_runs`, `payroll_payments` (RLS `app.hr_admin` en lecture, admin/finance en écriture ; `app.payroll_payment_guard`, `app.payroll_run_guard`, `period_guard`), `bank_transactions.payroll_payment_id` (exclusif avec `payment_id`). Requalification : `app.invoice_to_payroll(uuid)` (SECURITY DEFINER, contrôle `fin_write` + entité), sans contournement des garde-fous : affectations et paiements supprimés, facture annulée, réceptions retirées puis commande annulée. Frise : `ganttLabelEvery`, `ganttZoomFor` (src/lib/domain/gantt.ts).

### Aujourd'hui — tableau de bord (2026-12-08)
- `src/app/(app)/today/page.tsx` : une seule lecture de données (RLS) pour les deux vues (`?vue=tout`). Calculs purs dans `src/lib/domain/today.ts` (`weekStart`, `monthBounds`, `lastMonths`, `trendPct`, `agingBucket`, `mainCurrency`).
- Briques visuelles sans logique métier : `src/components/today/dashboard.tsx` ; frise 14 jours (agenda chargé en Suspense) : `today/next-days.tsx`.
- Règle SQL : sur les tables à RLS `project_ok`, filtrer dans une CTE `MATERIALIZED` avant de joindre `projects` pour éviter une boucle imbriquée coûteuse.
- Performance RLS (migration 0030, audit 2026-12-10) : les policies sont réécrites pour être évaluées une fois par requête — tests de rôle et d'identité en sous-SELECT non corrélé, accès projet par `id = ANY(app.visible_project_ids())` (+ `managed_project_ids`, `writable_project_ids`). **Toute nouvelle policy doit suivre ce modèle** : `(SELECT app.has_role(...))`, `(SELECT app.is_member())`, `tenant_id = (SELECT app.current_tenant_id())`, et `project_id = ANY ((SELECT app.visible_project_ids())::uuid[])` au lieu de `app.project_ok(tenant_id, project_id)` ; ne pas utiliser ce dernier modèle sur la policy SELECT de `projects` (un INSERT … RETURNING ne verrait pas la nouvelle ligne). Les fonctions `app.project_ok`, `fin_read`… restent pour les déclencheurs. Index sur les clés étrangères (0031).
- Tableaux de bord des rubriques : `business/dashboard.tsx`, `components/projects/projects-dashboard.tsx`, `biomedical/dashboard-view.tsx` (+ `components/biomedical/bio-dashboard.tsx`), `purchases/dashboard.tsx`, `finance/finance-dashboard.tsx` ; briques communes `components/today/dashboard.tsx` ; i18n `<module>Dash.*`.

### Fichiers (import / export) — 2026-12-08
- Pur : `src/lib/domain/data-io.ts` (normalisation, association colonnes, nombres/dates/booléens, références, CSV).
- Serveur : `src/lib/data-io/engine.ts` (`IO_KINDS` : types autorisés, capacité de lecture, importable ; `exportData`, `rowToValues`, `dataAccess`) ; route `GET /data/[kind]?format=xlsx|csv|pdf|modele[&project_id=]` ; PDF `src/lib/pdf/table.ts`.
- Actions : `src/lib/actions/data-io.ts` (dépôt → aperçu → confirmation ; chaque ligne passe par `saveRecordAction`).
- UI : `src/components/data-io/data-menu.tsx`. Ajouter un type = l'inscrire dans `IO_KINDS` (+ libellé `dataIo.kind.*`) ; il s'appuie sur `RECORD_DEFS`.

### Date du jour et fuseau (audit 2026-12-10)
- Ne jamais écrire `new Date().toISOString().slice(0, 10)` pour « aujourd'hui » (jour UTC). Serveur : `await serverToday()` (`src/lib/time/server.ts`, fuseau du cookie `kbio_tz`, Europe/Paris par défaut) ; client : `localIsoDay()` ; scripts : `isoDayIn(DEFAULT_TIME_ZONE)`.
- `dbAsCurrentUser` fixe `TimeZone` de la transaction sur ce fuseau : `current_date` et les conversions `timestamptz → date` suivent le jour de l'utilisateur.

### Composants communs et fiches (lot E, audit 2026-12-10)
- Actions côté client : `useRun`, `ActionError`, `DeleteButton` (`src/components/actions/use-run.tsx`) ; archivage `ArchiveButton` / `ArchiveToggle` (`components/records/archive-toggle.tsx`). Le résultat d'une action est toujours affiché (un refus de droit n'est jamais muet) ; ne plus recopier ces helpers dans les modules.
- Navigation : fil d'Ariane `Breadcrumbs` (`components/ui/breadcrumbs.tsx`) sur toutes les fiches ; onglets de fiche par `ViewTabs` (projet, opportunité, base GMAO compris) ; nom d'organisation cliquable `OrgLink` vers la fiche 360°.
- Titres d'onglet du navigateur : `export const generateMetadata = titled("<clé>")` (`src/i18n/metadata.ts`, clés `meta.*`) ; aucun titre ni `aria-label` en dur.
- Fiche organisation 360° : `/resources/organizations/[id]` — `loadOrganization` (`src/lib/queries/organizations.ts`, une rubrique chargée seulement si le rôle a la capacité, puis RLS), agrégats purs `src/lib/domain/organization.ts` (par devise, décimal).
- Format tableau de bord des fiches (tuiles + « À faire maintenant ») : organisation, base GMAO (`bases/[id]/base-dashboard.tsx`, `loadBaseFocus`), instrument (`tools/[id]/tool-dashboard.tsx`), protocole (`protocols/[id]/protocol-dashboard.tsx`, utilisations par `loadProtocol`), message Inbox (`inbox/[id]/item-dashboard.tsx`), rapport projet (`reports/[reportId]/report-dashboard.tsx`, masqué à l'impression).
43. **Comptes de base** (migration 0034, lot D, 2026-12-11) : en production l'application se connecte avec `kbio_app` (LOGIN, non superutilisateur, NOBYPASSRLS, NOINHERIT : sans `SET ROLE` elle n'accède à aucun schéma). `withUser` bascule en `app_authenticated` (RLS) ; `withSystem` bascule en `kbio_system` (BYPASSRLS mais ni propriétaire ni DDL : ne peut ni créer de table, ni désactiver la RLS, ni modifier ou effacer `audit_events`). Le propriétaire `kbio_owner` ne sert qu'aux migrations (service ponctuel `migrate`). Droits par défaut accordés à `kbio_system` sur les objets futurs. Tests `tests/db/app-role.test.ts` ; E2E de la CI exécutés avec `kbio_app`.
44. **Mise à jour VPS** (`deploy/update-vps.sh`) : sauvegarde, image précédente étiquetée `prev-<commit>`, construction, démarrage, santé ; en échec, migrations ajoutées annulées par leurs `.down.sql`, code et image précédents remis.

44. **Prévisionnel et contrôles (2026-12-11)** : migrations 0035 (justificatifs de notes de frais lisibles via la note), 0036 (`reference` sur `po_lines` et `invoice_lines`), 0037 (dimensions du comparateur sur `supplier_quotes` : conformité, performances, douane, consommables et maintenance annuels ; marque et modèle sur `quote_lines`). Calculs purs : `src/lib/domain/forecast.ts` (trésorerie 30/60/90, ancienneté, concentration, besoin de financement, hors budget, RH), `threeWayMatch` dans `src/lib/domain/finance.ts`, `lifecycleCost` dans `src/lib/domain/cost-compare.ts`. Les écrans lisent sous RLS de l'utilisateur ; aucune addition entre devises ; flux sans échéance jamais placés dans la projection. Migration 0038 : `inbox_items.outcome`, `created_kind`, `created_id`, statut `traite` ; `classifyInbox` / `extractFields` dans `src/lib/domain/inbox.ts`, création par `convertInboxItemAction` (une transaction, verrou sur l'élément).
