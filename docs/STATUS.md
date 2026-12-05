# STATUS — K'BIO ONE

_Dernière mise à jour : 2026-12-05_

## État des lots
| Lot | État | Notes |
|---|---|---|
| 0 Fondations | ✅ terminé | Stack, migrations, RLS, auth, shell, CI, seed, tests |
| 1 Référentiels / projets / Aujourd'hui | ✅ terminé | Voir détail ci-dessous ; restes listés |
| 2 Business | ✅ terminé | Recette 1 couverte en E2E ; restes listés |
| 3 Finances | ✅ terminé | Recette 3 couverte en E2E ; restes listés |
| 4 Biomédical | ✅ terminé | Recette 4 couverte en E2E ; restes listés |
| 5 Connecteurs / Inbox | ✅ terminé (messagerie IMAP/SMTP) | Drive/Asana/Agenda : liens manuels ; API en attente d'identifiants |
| 6 Assistant IA | ⏳ prochain | Choix fournisseur IA + autorisation données requis |
| 7 | ⬜ non commencé | Écrans « module prévu au lot N » sans données fictives |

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

## Lot 4 — livré
- Migration `0005_biomedical` (+ down testé) : equipment (code `EQ-NNNNNN`, dédoublonnage fabricant+modèle+série, provenance d'import), project_equipment, equipment_documents, maintenance_plans, parts + stock_movements (jamais négatif, append-only), interventions (code `INT-AAAA-NNNNN`, types multiples, `client_uuid` + `payload_hash`), intervention_equipment, measurements (critère min/max uniquement avec source), training_attendees, signatures (immuables, SHA-256), intervention_photos, intervention_reports (PV versionnés) ; réserves liées à une intervention/un équipement.
- Trois décisions séparées en base : résultat technique (technicien), validation qualité (responsable projet/direction/admin, fige l'intervention), autorisation d'exploitation clinique (humaine, signataire client obligatoire, impossible si non conforme ou réserve bloquante ouverte sur l'intervention ou l'équipement). Maintenance préventive validée → plan recalé.
- Écrans : Biomédical (parc filtré/paginé, import XLSX/CSV en 2 étapes, export Excel ; interventions ; échéancier de maintenance ; stock), fiche équipement (QR imprimable → `/b/CODE`, garantie, plans, historique, réserves), fiche intervention (équipements par code/scan, mesures, réserves, participants, pièces, photos, signatures, PV PDF filigrané « BROUILLON » tant que non validé), onglet projet Technique, Aujourd'hui (maintenances en retard, interventions à valider), recherche globale, « + Nouveau ».
- Terrain `/field` : hors ligne (service worker + IndexedDB), brouillons par utilisateur, synchronisation explicite idempotente (aucun doublon ; conflit signalé, brouillon conservé, « créer comme nouvelle »), photos envoyées après synchro ; cache vidé à la connexion.
- Seed : 2 équipements [FICTIF] + 1 plan de maintenance (idempotent).

## Lot 5 — livré
- Migration `0006_connectors` (+ down testé) : connections (une par utilisateur, aucune donnée secrète), connection_secrets (AES-256-GCM, aucune policy : inaccessible au rôle applicatif), sync_jobs (journal : test/lecture/envoi, essais, statistiques, erreur), inbox_items (privés jusqu'au rattachement, provenance immuable, idempotence par SHA-256 et Message-ID), inbox_attachments (original conservé), external_links, email_drafts (figés pendant/après envoi). Journal : types `email` et `document`. Audit sans contenu des messages.
- Messagerie IMAP/SMTP (choix Hostinger) : test réel à l'enregistrement (connexion IMAP + dossier + authentification SMTP), TLS obligatoire avec certificat vérifié (STARTTLS exigé sans TLS direct), lecture ciblée (un dossier, N derniers jours, expéditeurs connus par défaut, 50 messages par passage, lecture seule, curseur UID/UIDVALIDITY), réessais ×3 sur erreur réseau seulement, erreur d'authentification → statut « En erreur » visible, déconnexion = secret supprimé. Envoi uniquement après confirmation, verrou anti double envoi, réponse liée (In-Reply-To). Synchronisation manuelle et route planifiée `/api/cron/mail` (secret).
- K'Inbox : import de fichiers (PDF, Excel, Word, CSV, texte, .eml, images ; signature vérifiée) et notes ; suggestions déterministes (code projet, équipement, contact, domaine ; jamais de domaine grand public) avec niveau de confiance ; validation humaine → projet (+ organisation/contact/équipement), entrée de journal sourcée, pièces liées à l'équipement ; réaffectation, ignorer/restaurer, recalcul ; contenu externe affiché comme texte non fiable.
- Projet : onglet Documents (pièces rattachées + originaux téléchargeables + traçabilité, PV, liens Drive/Asana/Agenda, emails préparés). Aujourd'hui : éléments à traiter et erreur de messagerie. Recherche globale et « + Nouveau ».

## Tests exécutés (2026-12-05, lot 5)
- `npm test` : 148/148 ✅ dont db Inbox 10 (idempotence fichier/note/.eml, type refusé, confidentialité avant rattachement, projet modifiable requis, provenance immuable, liens externes, brouillons figés, secrets inaccessibles), db messagerie 7 **contre de vrais serveurs locaux** Dovecot IMAP + smtp-server (mauvais mot de passe, test réel, synchro filtrée avec doublon de Message-ID, curseur, UIDVALIDITY changée sans doublon, panne réseau ×3 puis restauration, envoi unique, déconnexion/reconnexion), unit (chiffrement 3, suggestions 6, configuration/erreurs 3).
- `npm run test:e2e` : 14/14 ✅ dont recette 5 (fichier → suggestion → validation → original retrouvé dans le projet → ré-import sans doublon ; messagerie : erreur d'authentification visible, connexion, synchro filtrée sans doublon, réponse envoyée après confirmation, déconnexion). Route planifiée vérifiée (401 sans/mauvais secret, exécution avec secret).
- lint ✅ · typecheck ✅ · build ✅.
- Non testé : serveur Hostinger réel (aucun identifiant fourni ; à faire par l'utilisateur depuis Inbox → Gérer la connexion).

## Restes connus lot 5 (non bloquants)
- Drive, Asana, Google Agenda : liens manuels par projet uniquement ; synchronisation API non activée (identifiants OAuth/jeton requis).
- Messages envoyés non copiés dans le dossier « Envoyés » IMAP ; pièces jointes à l'envoi non gérées.
- Extraction du contenu des PDF/Excel importés (OCR, lignes) : lot 6.
- Passage planifié : à configurer au déploiement (`CRON_SECRET` + planificateur).

## Tests exécutés (2026-12-05, lot 4)
- `npm test` : 119/119 ✅ (dont db biomédical 11 : code/doublon, RLS finance/autre tenant, plans, idempotence `client_uuid`, critère sans source refusé, résultat obligatoire, signatures immuables, validation par rôle + verrou + plan recalé, autorisation bloquée par réserve puis accordée, non conforme jamais autorisé, stock ; unit biomédical 7).
- `npm run test:e2e` : 12/12 ✅ dont recette 4 (import CSV avec doublon ignoré → technicien hors ligne : brouillon avec équipement, réserve bloquante, signature → retour réseau, synchro, une seule intervention → validation qualité → PV PDF → autorisation refusée (réserve) → levée avec preuve → autorisation ; lecture sans action). Correctifs de robustesse E2E lots 1/3 (pagination des listes, re-rendu après import).
- lint ✅ · typecheck ✅ · build ✅.

## Restes connus lot 4 (non bloquants)
- OCR de plaque signalétique : lot 6. Import : doublons ignorés (pas de mise à jour d'équipements existants).
- Réservation de pièces non implémentée (consommation directe uniquement).
- Une autorisation accordée n'est pas révoquée automatiquement si une réserve bloquante apparaît ensuite (alerte affichée sur l'équipement).
- Scan QR caméra selon navigateur (BarcodeDetector) ; saisie du code en repli. Photos WebP non intégrées au PV (JPEG/PNG oui).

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
- Messagerie `kbio-conseil.com` hébergée chez Hostinger : connecteur IMAP/SMTP standard (décision utilisateur 2026-12-05) à la place de Gmail OAuth.

## Blocages
- Vercel / base PostgreSQL de staging : accès non fournis.
- Stockage des originaux en production : adaptateur local seulement (Vercel = système de fichiers éphémère) ; choisir un stockage objet (S3, R2, Supabase Storage…) avant mise en ligne.

## Prochaine tâche
Lot 6 : Assistant IA, briefing, extraction documentaire, reporting. Décision requise : fournisseur/modèle IA et autorisation d'envoi de données (§4.8) ; clé API à fournir.
