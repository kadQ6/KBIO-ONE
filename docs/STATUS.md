# STATUS — K'BIO ONE

_Dernière mise à jour : 2026-12-04_

## État des lots
| Lot | État | Notes |
|---|---|---|
| 0 Fondations | ✅ terminé | Stack, migrations, RLS, auth, shell, CI, seed, tests |
| 1 Référentiels / projets / Aujourd'hui | ✅ terminé | Voir détail ci-dessous ; restes listés |
| 2 Business | ✅ terminé | Recette 1 couverte en E2E ; restes listés |
| 3 Finances | ✅ terminé | Recette 3 couverte en E2E ; restes listés |
| 4 Biomédical | ⏳ prochain | |
| 5–7 | ⬜ non commencé | Écrans « module prévu au lot N » sans données fictives |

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

## Lot 2 — livré
- Migration `0003_business` : documents (SHA-256), fx_rates, opportunities (+ historique d'étapes), tenders (dédoublonnage URL/référence), requirements, rfqs + rfq_suppliers (relances), supplier_quotes + quote_lines (provenance, confiance), comparison_matches, proposals / proposal_versions / proposal_lines (immuables une fois validées). Workflow contrôlé en base : transitions, Go requis avant consultation, motif pour perdu/abandonné, offre validée requise pour « offre envoyée » / « gagnée », gel après conversion. RLS par entité + rôle business.
- Écrans : Business (pipeline par étape, montants ouverts par devise sans mélange, filtres ; appels d'offres ; taux de change), fiche opportunité (Synthèse + historique + conversion ; Besoins ; Consultation avec fournisseurs, envoi/relance/réponse ; Devis avec import XLSX/CSV en 2 étapes et saisie manuelle ; Comparatif matriciel avec meilleur prix, absents, doublons, options, conditions, taux utilisé ou manquant, validation/rejet/affectation manuelle des rapprochements, export Excel, brouillon de négociation à copier ; Offre versionnée avec chiffrage rendu/marge/coûts fixes/risque, validation, export Excel).
- « + Nouveau » → Nouvelle opportunité.

## Lot 3 — livré
- Migration `0004_finance` (+ down testé) : period_closures, contracts (avenants), budgets/budget_lines (révisions, immuables une fois validées), purchase_orders/po_lines/receipts, invoices (client/fournisseur, avoirs, hors commande), bank_accounts, payments + payment_allocations (n:m, partiels, avances), expenses, bank_transactions. Triggers : transitions et approbation des commandes (direction/finance), réception ≤ reste et seulement commande envoyée, facture validée immuable, affectation même devise/tiers/sens sans dépassement, mois clôturé verrouillé. RLS : finances projet = admin/direction/finance ou responsable ; écriture finance = admin/finance ; achats invisibles au technicien.
- Chaque pièce conserve montant d'origine, taux, date et source (`resolveFx`, refus si taux manquant) ; montant projet généré.
- Indicateurs (`projectFinance`) : contractualisé, facturé, encaissé, créances (échues), engagé = max(commandé, facturé) par commande, encouru = max(reçu, facturé), décaissé, reste à engager/payer, trésorerie projet, coût final estimé, marge et taux ; budget mensuel prévu/engagé/réalisé.
- Écrans : onglets projet Achats (demande → approbation → envoi → réceptions, alerte facturé > commandé) et Finances (KPI, contrats, budget depuis offre validée/copie/vide, factures, paiements, avoirs, notes de frais) ; module Finances (synthèse par projet, créances échues + brouillon de relance, fournisseurs à payer, paiements, banque : import CSV/XLSX dédoublonné, suggestions et rapprochement manuel, solde bancaire distinct ; clôtures mensuelles) ; export comptable Excel ; Aujourd'hui : créances échues et commandes à approuver.

## Tests exécutés (2026-12-04, lot 3)
- `npm test` : 101/101 ✅ (dont unit finance 8 : indicateurs sans double comptage en 2 devises, rapprochement, relevés ; db finance 11 : flux achats et rôles, réception, technicien, immutabilité/doublons de factures, affectations, avoirs, budget verrouillé, clôture, autre tenant).
- `npm run test:e2e` : 11/11 ✅ dont recette 3 (commande USD → approbation finance → réception partielle → contrat + budget validé → factures client EUR / fournisseur USD → paiement partiel → KPI vérifiés au centime → créance + relance → banque : import, ré-import dédoublonné, rapprochement), technicien sans achats/finances, lecture sans édition.
- lint ✅ · typecheck ✅ · build ✅.

## Restes connus lot 3 (non bloquants)
- Factures saisies en en-tête (HT/TVA), sans lignes détaillées ; extraction PDF au lot 6.
- Réouverture d'une période clôturée non proposée (corrections par écriture datée sur période ouverte).
- Fiscalité : TVA saisie par pièce, pas de règles par entité.

## Tests exécutés (2026-12-04, lot 2)
- `npm test` : 82/82 ✅ (unit 46 : montants/taux, import (détection colonnes, sous-totaux, PU déduit, nombres ambigus), comparateur, chiffrage, workflow ; db 36 : workflow et règles d'étape, immutabilité des offres, conversion idempotente y compris concurrente, isolation, dédoublonnage AO).
- `npm run test:e2e` : 8/8 ✅ dont recette 1 (organisations → taux USD→EUR → opportunité → 2 besoins → 2 devis CSV importés (EUR, USD) → rapprochement → comparatif + export → offre depuis meilleurs prix → validation → workflow jusqu'à gagnée → projet créé une seule fois), lecteur sans édition, technicien sans accès.
- lint ✅ · typecheck ✅ · build ✅.

## Restes connus lot 2 (non bloquants)
- Extraction automatique des devis PDF : lot 6 (IA) ; aujourd'hui original conservé + saisie manuelle.
- Création d'une opportunité directement depuis un appel d'offres : liaison manuelle (champ « Opportunité » de l'AO).
- Envoi des consultations / brouillons de négociation par e-mail : lot 5 (connecteur mail à choisir).
- Échéances business dans « Aujourd'hui » : à intégrer au lot 7 (les prochaines actions sont visibles dans la liste Business).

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
- Stockage des originaux en production : adaptateur local seulement (Vercel = système de fichiers éphémère) ; choisir un stockage objet (S3, R2, Supabase Storage…) avant mise en ligne.

## Prochaine tâche
Lot 4 : Biomédical — référentiel équipements, import parc, interventions, réserves, PDF, terrain/PWA, synchronisation hors ligne.
