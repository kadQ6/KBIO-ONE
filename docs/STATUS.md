# STATUS — K'BIO ONE

_Dernière mise à jour : 2026-12-07 (numérotation légale des factures)_

## État des lots
| Lot | État | Notes |
|---|---|---|
| 0 Fondations | ✅ terminé | Stack, migrations, RLS, auth, shell, CI, seed, tests |
| 1 Référentiels / projets / Aujourd'hui | ✅ terminé | Voir détail ci-dessous ; restes listés |
| 2 Business | ✅ terminé | Recette 1 couverte en E2E ; restes listés |
| 3 Finances | ✅ terminé | Recette 3 couverte en E2E ; restes listés |
| 4 Biomédical | ✅ terminé | Recette 4 couverte en E2E ; restes listés |
| 5 Connecteurs / Inbox | ✅ terminé (messagerie IMAP/SMTP) | Drive/Asana/Agenda : liens manuels ; API en attente d'identifiants |
| 6 Assistant IA / reporting | ✅ terminé (IA désactivée par défaut) | Fournisseur Anthropic Claude ; clé API non fournie : testé contre un faux serveur local uniquement |
| 7 Durcissement / recette / déploiement | ✅ terminé (hors mise en ligne) | Mise en ligne bloquée : accès Vercel/PostgreSQL et bucket S3 |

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

## Lot 7 — livré
- Sécurité HTTP : CSP stricte (sans `unsafe-eval` en production), HSTS (production), COOP, nosniff, X-Frame-Options, Referrer/Permissions-Policy ; téléchargements de pièces en `attachment` + CSP `sandbox`. **Vrai statut 404** (suppression du `loading.tsx` qui forçait 200).
- Limite de débit IA par utilisateur (`AI_RATE_LIMIT`, 20 / 10 min par défaut), sans appel au fournisseur au-delà.
- Tâches planifiées : authentification commune (`cronAuthorized`), nouvelle purge `/api/cron/maintenance` (tentatives de connexion, sessions expirées, invitations, journaux de synchro ; rétention configurable) ; `vercel.json` (région Paris, crons).
- Migration `0008_hardening` (+ down) : index des clés étrangères filtrées (responsables, « mes » éléments) et des purges ; audit FK fait (colonnes d'audit volontairement non indexées).
- Sauvegarde/restauration : `scripts/backup.sh` / `scripts/restore.sh` — **restauration réelle exécutée** sur une base jetable : 74 tables aux comptages identiques, 231 politiques RLS, droits, triggers, fonctions et pièces identiques ; application démarrée dessus (santé OK, E2E connexion 2/2).
- Accessibilité : contrastes des statuts corrigés (vert/orange, rouge sombre), liens soulignés dans les messages ; scan axe-core WCAG 2.1 AA sans violation grave/critique sur 19 pages.
- Aujourd'hui : **échéances commerciales** (remise d'offre, prochaine action, réponse fournisseur attendue, 14 j + retards).
- Documentation : `docs/GUIDE.md`, `docs/PERMISSIONS.md` (générée depuis la matrice, test de synchronisation), `docs/DEPLOYMENT.md` (variables, mise en ligne, sauvegarde, intégrations, blocages), README, `.env.example`.

## Tests exécutés (2026-12-05, lot 7)
- `npm test` : 171/171 ✅ dont db maintenance 3 (purge ciblée, rétention configurable, refus cron sans/mauvais/court secret), db IA limite de débit, unit matrice des droits ↔ documentation.
- `npm run test:e2e` : 21/21 ✅ dont recette 7 : en-têtes de sécurité, 404 réels, santé, crons 401 ; accessibilité axe (19 pages) ; clavier ; échéance commerciale dans Aujourd'hui ; isolation `autre@exemple.test` (projet, `/go`, rapport, pièce, recherche, liste, export finance, assistant).
- lint ✅ · typecheck ✅ · build ✅.
- Non testé : déploiement Vercel, base managée, Hostinger réel, API Anthropic réelle (accès/clé non fournis).

## Favoris et vues enregistrées — livré (complément lot 7)
- Migration `0009_favorites_views` (+ down testé) : `favorites` (projet, opportunité, équipement) et `saved_views` (par liste), personnels (RLS : auteur + espace), noms uniques par liste, requête bornée.
- Étoile sur les fiches projet, opportunité et équipement ; section « Mes favoris » dans Aujourd'hui (un enregistrement devenu inaccessible ou archivé n'apparaît plus).
- Vues enregistrées sur toutes les listes filtrables (projets, business, appels d'offres, parc, interventions, maintenance, stock, ressources, Inbox) : enregistrer la vue courante, rappeler, supprimer.
- Correctif : la barre de filtres affiche désormais les filtres actifs après une navigation côté client (rappel de vue, restauration des filtres persistants).
- Tests : db favoris/vues 3 (privés, inter-espace refusé, doublon, hors périmètre/archivé masqué, contraintes), unit normalisation 2, E2E 1 (étoile → Aujourd'hui → retrait ; vue enregistrée → rappelée → invisible pour un autre utilisateur → supprimée). Total : `npm test` 176/176, E2E 22/22, lint, typecheck, build OK.

## Stockage objet S3 — livré (complément lot 7)
- Pilote `STORAGE_DRIVER=s3` (AWS S3 ou compatible : R2, Scaleway, OVH, MinIO) via le SDK AWS officiel, même interface que le stockage local ; clé = espace/SHA-256 ; **intégrité vérifiée à chaque lecture** (local et S3) ; aucune URL publique ou présignée.
- `/api/health` contrôle aussi le stockage (503 si bucket inaccessible).
- `scripts/storage-sync.ts` (local ↔ S3, idempotent, intégrité vérifiée) ; `backup.sh` / `restore.sh` gèrent le bucket.
- Tests : db stockage 5 contre un serveur S3 local (s3rver) : écriture/relecture, idempotence, préfixe, fichier altéré refusé, identifiant inconnu et bucket absent → santé en erreur, configuration incomplète refusée, clé invalide, pilote local. **Recette E2E complète 22/22 exécutée avec l'application sur S3** (aucun fichier écrit en local). Aller-retour 66 pièces local → S3 → local identique ; sauvegarde depuis S3 et restauration vers S3 exécutées. Santé 200 puis 503 à l'arrêt du S3.
- Limite des tests : s3rver ne recalcule pas la signature SigV4 ; **non testé contre un vrai fournisseur S3** (aucun bucket fourni).

## Amorçage production — livré (complément lot 7)
- `npm run db:bootstrap` (`scripts/bootstrap.ts`, logique `src/lib/ops/bootstrap.ts`) : espace + première entité + invitation administrateur à usage unique ; aucun mot de passe en ligne de commande ; `--dry-run` ; refus si espaces existants (sauf `--allow-additional-tenant`), identifiant pris, données [FICTIF] ou adresse de démonstration en production ; journalisé (source `bootstrap`).
- Tests : db amorçage 2 (création complète, jeton stocké haché, audit, mot de passe faible refusé, invitation acceptée puis inutilisable, connexion admin ; tous les refus). Exécution réelle sur une base vierge migrée : paramètres invalides (code 2), simulation sans écriture, adresse de démo refusée en mode production, création, relance refusée ; invitation acceptée dans le navigateur → Aujourd'hui, admin et entité visibles dans Paramètres, lien rejoué refusé.
- Stabilité des recettes : la recette 6 attend la fin de l'enregistrement des paramètres IA avant de recharger ; les recettes 1 et 6 clôturent leurs risques de test en fin de parcours (ils évinçaient ceux des recettes suivantes dans Aujourd'hui). Total : `npm test` 183/183, E2E 22/22, lint, typecheck, build OK.

## Essai Hostinger — outillé, non exécuté
- `scripts/mail-check.ts` : essai réel avec le code de l'application (TLS + certificats vérifiés, connexion IMAP + dossier + authentification SMTP, lecture seule de 5 messages max, contenus non affichés, `--send-to-self` = un seul message vers sa propre adresse). Mot de passe demandé sans écho, jamais affiché ni stocké.
- Validé contre Dovecot + SMTP locaux (succès, mauvais mot de passe → `auth`, sans TLS hors autorisation → refus, envoi à soi accepté).
- **Non exécuté contre Hostinger** : l'environnement de développement ne résout pas `imap.hostinger.com` (pas d'accès réseau IMAP/SMTP) et aucun identifiant n'a été fourni ; à lancer par l'utilisateur sur son poste.

## Essai Anthropic réel — outillé, en attente de la clé
- `scripts/ai-check.ts --yes` : essai réel via le code de l'application sur l'espace démo [FICTIF] (synthèse de rapport modèle simple, assistant à outils sous RLS modèle avancé, extraction structurée d'une note), journal `ai_runs` affiché (modèle, jetons, cache, coût estimé), paramètres IA de l'espace restaurés ; refusé en production, sans `--yes`, sans clé ou avec `ANTHROPIC_BASE_URL`.
- Validé contre le faux serveur local (simulation marquée) ; `api.anthropic.com` joignable depuis l'environnement (401 sans clé).
- **Non exécuté** : la clé ne peut pas être fournie comme secret réseau pour les hôtes Anthropic ; elle doit être ajoutée comme variable d'environnement `ANTHROPIC_API_KEY` de l'environnement cloud « KBIO-ONE » (créé pour ce dépôt), puis une nouvelle session lancée.

## Hébergement VPS Hostinger — EN LIGNE (2026-12-05) : https://one.kbio-conseil.com
- Vérifié depuis l'extérieur : certificat Let's Encrypt propre au domaine (valide jusqu'au 2027-03-05), santé OK (base + stockage), page de connexion, en-têtes CSP/HSTS/X-Frame-Options/nosniff, pages protégées → connexion, cron sans secret → 401. Cockpit historique non modifié.

- Accès API Hostinger (jeton enregistré sur l'environnement cloud) : VPS KVM 2 Ubuntu 24.04 (187.124.216.88) ; DNS `one` → VPS déjà présent ; nginx de l'hôte sert d'autres sites (le sous-domaine renvoie aujourd'hui vers le cockpit historique).
- `Dockerfile`, `deploy/docker-compose.yml`, `deploy/entrypoint.sh` (migrations + amorçage idempotent + serveur), `deploy/nginx-one.kbio-conseil.com.conf`, `deploy/install-vps.sh` (installation complète en une commande SSH, sans toucher aux autres sites).
- Vérifié : démarrage de production sur base vierge (migrations, invitation, HSTS, santé), redémarrage sans ré-amorçage ; syntaxe du script et du compose.
- Non vérifié : construction de l'image Docker (pas de Docker dans l'environnement de développement) et exécution sur le VPS. La création du projet via l'API Docker de Hostinger a été bloquée par le pare-feu Cloudflare de l'API ; installation à lancer en SSH par l'utilisateur.

## Retours de recette en ligne (2026-12-05)
- **Paiements corrigeables et supprimables** (retour : avance de 39 711,22 € à une date erronée) : date/montant/référence/mode/compte modifiables depuis la facture (onglet Finances du projet, ligne « Payé le … ») et depuis Finances › Paiements (clic sur la date) ; suppression (×) avec ses affectations. Migration `0010_payment_edit` (+ down) : paiement rapproché en banque figé (annuler le rapprochement d'abord), paiement affecté : tiers/sens/devise/entité figés et montant ≥ total affecté ; mois clôturé : bloqué ; taux des affectations recalculés à la nouvelle date.
- Accessibilité : tableaux défilants atteignables au clavier (axe `scrollable-region-focusable` sur Paramètres › IA).
- `scripts/project-import.ts` : création d'un projet complet (entité, client, fournisseurs, jalons chaînés, actions, note) depuis un JSON sur l'entrée standard, sous l'identité d'un admin/direction (RLS, audit) ; données hors dépôt.
- Tests : db paiements 1 + import 2 ; E2E recette 3 (paiement corrigé depuis la facture puis supprimé) ; lot1 rendu robuste à la pagination. `npm test` 186/186, E2E 22/22, lint, typecheck, build OK.

## GMAO par projet — livré (2026-12-05, retour utilisateur)
- Décisions utilisateur : **un équipement appartient à une seule base GMAO (projet)** — remplace l'association multiple prévue par la spec ; transfert possible et tracé ; **budget GMAO dédié**.
- Migration `0011_gmao` (+ down testé, reprise des rattachements existants, `project_equipment` supprimée) : `equipment.project_id`, `equipment_transfers` (trigger ; transfert refusé si demande ouverte), `work_orders` (code `DI-AAAA-NNNNN`, priorités, transitions et horodatages en base, équipement de la base uniquement, panne → `en_panne` puis `en_service` à la résolution), `gmao_settings` (taux horaire, délais cibles, objectif de disponibilité), `gmao_budget_lines` (année × poste), `maintenance_costs`. Intervention : équipement d'une autre base refusé, sans base → rattaché. RLS : équipement visible/modifiable dans le périmètre de sa base.
- Écrans : Biomédical › **Bases GMAO** (compteurs par projet, équipements sans base) ; `/biomedical/bases/[id]` : Tableau de bord (disponibilité, MTBF, MTTR, délai de prise en charge, respect des délais, préventif réalisé, budget consommé — définitions affichées, « — » si non calculable), Parc, Sites (rattachement, emplacements, compteurs), Planning annuel (réalisé / en retard / prévu), Demandes & OT (création d'intervention liée, résolution/rejet motivés, hors délai), Interventions, Budget (prévu/réalisé/écart, coûts, main-d'œuvre = heures × taux). Fiche équipement : base + historique des transferts. Parc global : colonne et filtre « base ».
- Tests : unit GMAO 9 ; db GMAO 5 ; E2E GMAO 1 (+ axe sur 5 onglets). `npm test` 200/200, E2E 23/23, lint, typecheck, build OK.
- Restes : stock par base (stock global conservé), coût des pièces non valorisé automatiquement (saisie des coûts), demandes d'intervention par le client (accès externe) non prévues.

## GMAO lot 1 — référentiels d'intervention — livré (2026-12-05)
- Migration `0012_gmao_referentials` (+ down testé) : `gmao_technicians` (base, taux horaire, compétences, habilitations + échéance, actif) et `intervention_workers` (heures par technicien, même base, actif) ; `gmao_protocols` / `gmao_protocol_items` (type d'intervention, révision, constat ou mesure ; seuil ⇒ source du critère) ; `intervention_checklists` / `checklist_results` (copie figée du protocole, conformité des mesures calculée en base, « non conforme » commenté, **intervention non terminable si point obligatoire non renseigné**) ; `tools` (ECME / outillage, base ou commun), `tool_calibrations` (dernier étalonnage ⇒ validité ; non conforme ⇒ hors service), `intervention_tools` (**ECME refusé s'il n'est pas étalonné et valide à la date de l'intervention**, échéance figée). Tout est verrouillé après validation de l'intervention.
- Écrans : onglet **Référentiels** de la base (techniciens avec heures cumulées, protocoles, ECME et outillage avec validité) ; pages Protocole (points de contrôle) et Instrument (étalonnages, interventions où il a servi, alerte si dernier étalonnage non conforme) ; fiche intervention : Intervenants et heures, Checklists (saisie point par point, avancement, non-conformités), ECME et outillage utilisés.
- Budget : main-d'œuvre = heures des intervenants × taux du technicien (à défaut taux de la base) ; sans intervenant : durée × taux de la base ; heures sans taux signalées.
- Tests : unit +2 ; db référentiels 3 ; E2E référentiels 1 (+ axe onglet Référentiels). `npm test` 205/205, E2E 24/24, lint, typecheck, build OK.

## GMAO lot 2 — logistique — livré (2026-12-05)
- Migration `0013_gmao_logistics` (+ down testé). **Stock par magasin** : `stock_movements.project_id` = magasin de la base (NULL = magasin central). Reprise : tous les mouvements existants sont rattachés au magasin central (le lien projet reste porté par l'intervention). Niveau jamais négatif par magasin ; une consommation d'intervention est prélevée dans le magasin de sa base (approvisionner par entrée ou transfert). Transferts = deux mouvements `transfert` opposés liés (`transfer_id`, contrôle différé en fin de transaction). `unit_cost` sur les entrées d'un magasin de base (devise du projet) ⇒ coût moyen pondéré, valeur du stock, **pièces consommées valorisées dans le budget** (poste Pièces, nature préventif/correctif). `stock_levels` : seuil et emplacement par base.
- **Accessoires** (`equipment_accessories`) : quantité, référence, n° de série, statut (présent, manquant, défectueux, remplacé, retiré), consommable, péremption — fiche équipement.
- **Atelier** (`workshop_jobs`, code `AT-AAAA-NNNNN`) : entrée (état, accessoires reçus, provenance) → diagnostic → réparation / attente pièces → sortie (réparé, irréparable, sous-traité ; remis à). Transitions et cohérences en base, un seul passage ouvert par équipement, diagnostic exigé avant réparation, réparation décrite avant sortie « réparé » ; équipement « en maintenance » à l'entrée puis « en service » / « hors service ». Intervention corrective liée en un clic. Indicateurs : passages en cours, en attente de pièces, immobilisation moyenne, taux de réparation.
- Écrans : onglets **Atelier** et **Stock** de la base ; fiche équipement : accessoires et passages en atelier ; Biomédical › Stock : niveau tous magasins.
- Correctif transverse : dates renvoyées par la base comparées comme texte (`String(Date)`) ⇒ retards de jalons/actions/factures, garantie et échéances de plans mal signalés, date par défaut de « Consommer une pièce » vide. Remplacé par `isoDay` (`src/lib/utils.ts`).
- Tests : unit +3 ; db logistique 3 ; E2E logistique 1 (+ axe onglets Stock et Atelier). `npm test` 211/211, E2E 25/25, lint, typecheck, build OK.

## GMAO lot 3 — documentation technique et indicateurs — livré (2026-12-05)
- Migration `0014_gmao_docs_kpis` (+ down testé) : `model_documents` (fabricant + modèle normalisés — casse, accents, espaces ignorés —, modèle vide = tous modèles du fabricant ; type : notice d'utilisation, manuel de service, fiche technique, protocole fabricant, certificat/CE, schéma, autre ; révision, langue, date) partagés entre bases, lisibles dans le périmètre biomédical ; `equipment.acquisition_value`.
- Écrans : onglet **Documentation** de la base (modèles du parc, documents existants, modèles sans documentation signalés, téléversement PDF/Word/Excel/CSV/texte/image vérifié par signature) ; fiche équipement : documentation de son modèle, valeur d'acquisition.
- Tableau de bord : **indicateurs complémentaires** — taux de panne (par équipement et par an), part du préventif (nombre et heures), backlog (demandes ouvertes + atelier + préventif en retard), coût moyen par équipement, coût / valeur du parc (partiel si valeurs manquantes, nombre d'équipements valorisés affiché) — et **classement des équipements** (coût de maintenance réparti, pannes, heures d'arrêt, coût/valeur). Définitions affichées ; budget réalisé = coûts + main-d'œuvre + pièces.
- Tests : unit +3 ; db documentation 1 ; E2E documentation/indicateurs 1 (+ axe onglet Documentation). `npm test` 215/215, E2E 26/26, lint, typecheck, build OK.
- GMAO : les trois lots demandés sont livrés.

## RH projets (Ressources › RH) — livré (2026-12-05)
- Migration `0015_hr` (+ down testé) : `hr_people` (employeur = une entité du groupe **ou** une organisation externe qui refacture, contrat, période d'emploi, compte utilisateur facultatif, « compter en finance projet »), `hr_cost_rates` (coût employeur mensuel = brut + charges + autres, en vigueur à partir d'un mois, devise), `hr_allocations` (% du temps par mois et par projet ; **total ≤ 100 % par personne et par mois tous projets**, mois dans la période d'emploi, contrôlés en base) ; `expenses.person_id` (note de frais rattachée à la personne).
- Confidentialité : coûts individuels visibles et saisissables par admin, direction, finance uniquement ; chef de projet = fiches sans salaire, affectations de ses projets, coût RH **agrégé** de ses projets ; technicien / lecture : rien.
- Écrans : onglet **RH** de Ressources (personnes, charge du mois et projets, coût mensuel, affectation sur une période, bilan par projet et par personne : mois-ETP, coût salarial, notes de frais approuvées) ; fiche personne (coûts mensuels, affectations, bilan par projet, notes de frais) ; finances projet : section **Coûts RH** (engagé = mois affectés, réalisé = mois écoulés, hors finance, affectations sans coût et taux manquants signalés) ; note de frais : champ Personne (RH).
- Finance projet : coût RH compté dans l'engagé, l'encouru, le coût final estimé et le budget mensuel (sauf personnes « hors finance », p. ex. sous-traitant déjà facturé par facture fournisseur). Conversion en devise projet au taux daté de fin de mois ; sans taux, montant exclu et signalé.
- Tests : unit +4 ; db RH 5 ; E2E RH 1 (+ axe onglet RH). `npm test` 224/224, E2E 27/27, lint, typecheck, build OK.

## Équipes (Ressources › RH) — livré (2026-12-05)
- Migration `0016_hr_teams` (+ down testé) : compétences et langues sur la fiche ; `hr_absences` (congés, formation, indisponible, autre — **aucun motif médical ou personnel stocké**) ; `hr_missions` (objet, projet facultatif, destination, pays, dates, statut prévue → confirmée → terminée / annulée, transport, hébergement) ; **pas deux missions actives d'une même personne sur des dates qui se chevauchent** (contrôle en base, missions annulées ignorées).
- Droits : lecture rôles RH et chefs de projet ; indisponibilités gérées par admin / direction / finance ; missions par les rôles RH ou par le chef de projet pour ses projets ; technicien / lecture : aucun accès.
- Écrans : onglet RH — recherche par nom / compétence / langue, compétences, disponibilité du mois (jours d'absence, missions, % libre), missions en cours et à venir ; fiche personne — missions (alerte si chevauchement avec une indisponibilité), indisponibilités.
- Tests : unit +1 ; db +1 ; E2E RH étendu. `npm test` 226/226, E2E 27/27, lint, typecheck, build OK.

## Révocation automatique de l'autorisation d'exploitation — livré (2026-12-05)
- Migration `0017_auth_revocation` (+ down testé) : nouvel état d'autorisation **suspendue** (`suspended_at`, réserve en cause `suspended_reservation_id`). Dès qu'une réserve bloquante ouverte apparaît (création, passage en bloquante, réouverture, rattachement) sur une intervention autorisée ou l'un de ses équipements, toutes les autorisations concernées passent « suspendue », quel que soit l'auteur de la réserve (technicien compris). La suspension n'est jamais posée ni retirée à la main ; ré-autorisation par une personne habilitée une fois les réserves levées (ou refus). Auteur et date de l'autorisation initiale conservés ; journal d'audit.
- Reprise : les autorisations déjà accordées avec une réserve bloquante ouverte sont suspendues à la migration.
- Écrans : alerte sur l'intervention (date, réserve en cause), badge « Suspendue », message équipement mis à jour, section **Autorisations suspendues** dans Aujourd'hui (rôles biomédicaux), PV : statut affiché.
- Tests : db +1 ; E2E lot 4 étendu (réserve rouverte ⇒ suspension ⇒ Aujourd'hui). `npm test` 227/227, E2E 27/27, lint, typecheck, build OK.

## Réservation de pièces — livré (2026-12-05)
- Migration `0018_part_reservations` (+ down testé) : `part_reservations` (intervention, pièce, quantité, consommé, besoin le, statut réservée → consommée / libérée) dans le magasin de la base de l'intervention. **Disponible = niveau − réservations actives** : une réservation ne peut dépasser le disponible ; une sortie (autre intervention, transfert, ajustement) ne peut entamer les réservations des autres. La consommation par l'intervention solde sa réservation ; validation ou annulation de l'intervention ⇒ reliquat libéré ; libération manuelle possible ; réservation close figée.
- Écrans : fiche intervention — section **Pièces réservées** (consommé / réservé, statut, Libérer) ; onglet Stock de la base — colonnes **Réservé** et disponible.
- Correctif transverse : après une erreur serveur, React 19 réinitialisait les formulaires (saisies perdues, **listes revenues silencieusement au premier choix** — risque d'enregistrer une autre valeur que celle choisie). Tous les formulaires à action conservent désormais leurs valeurs (`src/lib/form.ts`).
- Tests : db +1 ; E2E logistique étendu (réservation refusée au-delà du stock, puis acceptée avec la même pièce, consommation imputée, disponible affiché). `npm test` 228/228, E2E 27/27, lint, typecheck, build OK.

## Agenda (lecture seule) et fuseau horaire — livré (2026-12-06, retour utilisateur)
- Connexion par **adresse iCal privée** (Google Agenda ; Outlook et iCloud acceptés), par utilisateur : migration `0024_calendar` (+ down) ajoute `calendar` aux fournisseurs de `connections` ; adresse **chiffrée** (`connection_secrets`, AES-256-GCM), jamais réaffichée (champ vidé après succès), effacée à la déconnexion. Hôtes autorisés uniquement (pas de SSRF, redirections contrôlées), 10 s, 5 Mo max, cache 10 min, état dernier succès / erreur visible.
- Lecture `ical.js` : fuseaux VTIMEZONE, récurrences, exceptions déplacées, dates exclues, annulés ignorés (`src/lib/domain/calendar.ts`, tests unitaires).
- Aujourd'hui : carte **Agenda** (7 jours, groupés par jour, actualiser, lien vers `/today/agenda`) ; états « non connecté » (bouton Connecter), « erreur » (motif + lien de correction). Page `/today/agenda` : prochains jours, connexion, renommage sans ressaisir l'adresse, mode d'emploi Google Agenda.
- **Fuseau horaire** : détecté sur l'appareil (cookie `kbio_tz`, Europe/Paris par défaut) ; la date de fraîcheur et la date du jour d'Aujourd'hui sont désormais locales (ex. Djibouti) au lieu de Paris/UTC. E2E fixés sur Europe/Paris.
- Limite connue : lecture seule (pas de création d'évènement). L'écriture nécessitera l'API Google Calendar avec un client OAuth Google (identifiants à créer par K'BIO).
- Vérifié : connexion réelle à un agenda Google public, refus d'un hôte non autorisé, renommage, déconnexion (secret effacé). `npm test` 226/226, E2E 26/26, lint, typecheck, build.

## Refonte de la rubrique Aujourd'hui — livré (2026-12-06, retour utilisateur)
- 4 chiffres clés cliquables (ancre vers le détail) : actions à 7 jours (dont en retard), à arbitrer, projets en vigilance (sur actifs), créances échues avec montants **par devise sans addition** — remplacée par échéances commerciales ou jalons selon les droits.
- Briefing du jour **déterministe** (3 lignes calculées depuis les mêmes données affichées : actions, prochaine échéance, points bloquants), sans IA ; le briefing IA reste accessible si l'assistant est activé.
- Actions prioritaires inchangées (motifs + Fait / +1 j / +7 j / Modifier). Nouveau bloc **Décisions attendues** : commandes à approuver, Go/No-Go en attente (`stage = go_nogo`, sans décision), autorisations suspendues, interventions à valider. **Points de vigilance** = réserves bloquantes + risques critiques.
- **Portefeuille** compact : tous les projets actifs/suspendus/en préparation, santé (critique / vigilance / conforme, `projectHealth`, motifs affichés), statut, prochain jalon et sa date ; aucun pourcentage d'avancement.
- Tests : unit +2 (`projectHealth`, `totalsByCurrency`) → 107/107 ; E2E concernés 12/12 (lot1, lot4, lot6, lot7 dont accessibilité axe, favoris, mobile) ; lint, typecheck, build OK.

## Identité visuelle K'BIO ONE — livré (2026-12-06)
- Composant `src/components/brand/brand-logo.tsx` : wordmark « K’BIO ONE » + slogan « EXECUTIVE PLATFORM », rendu en texte (net à toutes tailles) ; slogan réparti lettre par lettre sur la largeur exacte du wordmark. Couleurs du logo en variables CSS : `--brand-bg` #1A2B3E, `--brand-accent` #7DC7C2, `--brand-tagline` #B3C3D0.
- Placé sur : barre latérale (logo complet ; icône seule si repliée, lien vers Aujourd'hui), page de connexion (bandeau bleu nuit), barre du haut sur mobile (icône).
- Barre latérale alignée sur le fond du logo (`--sidebar` #1A2B3E, actif #2B4058) ; icône / favicon / manifeste recolorés (fond #1A2B3E, point #7DC7C2). Mode sombre inchangé.
- Vérifié : lint, typecheck, tests unitaires 105/105, captures desktop (connexion, Aujourd'hui) et mobile sur base locale fictive. Non redéployé sur le VPS (à faire après validation).

## Factures détaillées en lignes — livré (2026-12-06)
- Migration `0019_invoice_lines` (+ down testé) : `invoice_lines` (position, libellé, quantité, unité, PU, remise %, TVA %, ligne de commande liée) ; montants HT/TVA calculés en base. Dès qu'une facture a des lignes, son en-tête (HT, TVA, TTC) est recalculé à partir d'elles ; sans ligne, la saisie en en-tête reste possible. Lignes modifiables uniquement en brouillon ; une ligne de commande doit appartenir à la commande de la facture.
- Écran **Facture** (`/finance/invoices/[id]`, lien « Détail » depuis l'onglet Finances du projet) : en-tête, lignes, ajout / modification / suppression ; facture fournisseur : **Reprendre les lignes reçues de la commande** (quantités reçues non encore facturées, au prix de la commande) et contrôle par ligne (écart de prix, facturé au-delà du reçu).
- Tests : db +3, unitaire +1, E2E finances étendu (facture client ventilée → en-tête 3 000 + 600 TVA ; facture fournisseur reprise de la commande). `npm test` 234/234, E2E 27/27 (après intégration des PR logo et Aujourd'hui), lint, typecheck, build OK.

## Interfaces métier — livré (2026-12-06, branche `interfaces-metier`)
Suite des maquettes « une identité, cinq interfaces métier » (design system K'BIO ONE).
- **Planning des projets** (`/projects/planning`, lien depuis Projets) : frise des projets actifs (période début → fin), jalons (losange ; dépassé en rouge avec « dépassé de N j », atteint en vert), période entre un jalon et celui dont il dépend, ligne « aujourd'hui », santé du projet, échelle semaine / mois / trimestre, filtre entité. Rendu serveur sans script. Onglet **Planning** du projet : même frise au-dessus de la liste des jalons. Échelle testée (`src/lib/domain/gantt.ts`).
- **Achats** (`/purchases`, nouvelle entrée de menu, `purchases.view`) : tableau type tableur de toutes les lignes de commande (tous projets, RLS), en-têtes figés, totaux HT par devise, filtres (texte, statut, projet, entité), export Excel (`/purchases/export`, mêmes filtres). **Édition en cellule** des demandes non approuvées (désignation, quantité, unité, PU, TVA) : double-clic, Entrée ou saisie directe ; Entrée valide et descend, Tab passe à la cellule suivante, Échap annule ; commandes approuvées figées (trigger existant). Action `updatePoLineCellAction` (capacité `purchases.edit`, validation par colonne).
- **Synthèse direction** (Finances › Synthèse) : bandeau d'indicateurs par devise choisie (facturé, encaissé avec jauge, créances échues, trésorerie projets, pipeline pondéré, TVA à récupérer), graphique facturé / encaissé des 6 derniers mois (TTC, une devise, sans addition entre devises), colonne **Santé** des projets.
- Collage d'un bloc copié depuis Excel (Ctrl/Cmd+V) à partir de la cellule active, sur les demandes modifiables ; cellules refusées comptées.
- Alignement sur les maquettes : **Kanban** avec indicateurs (pipeline total et pondéré par devise, gagnées dans l'année + taux de transformation, relances en retard) et colonne **Gagnée** (carte → projet créé) ; **Achats** avec onglets Lignes de commande / **Factures fournisseurs** (HT, TVA, TTC, paiement, TVA récupérée, ligne en retard en rouge) et indicateurs (TVA à récupérer, factures à payer dont échues, taux EUR/DJF du jour) ; **Synthèse direction** : marge brute, **encaissements attendus** (factures à émettre, échéances, retards).
- **Terrain sur téléphone** : une étape par écran (Intervention → Équipements → Travaux et mesures → Réserves et photos → Résultat et signature), barre de progression, bandeau « Hors connexion · N envois en attente », résultat en gros boutons (Conforme / Réserve / Non conforme), boutons 48 px « Suivant : … ». Sur grand écran, formulaire complet inchangé.
- Tests : unit planning +3 ; E2E `interfaces.spec.ts` 3 (planning, achats : modification au clavier puis ligne figée après approbation + export, direction) ; lot 3 adapté (deux liens « Achats ») ; axe +2 pages (`/purchases`, `/projects/planning`). `npm test` 237/237, E2E 32/32 (+1 ignoré : messagerie ; dont mobile terrain par étapes), lint, typecheck, build OK.

## Décisions V1 du 2026-12-06 — livré (branche `decisions-v1`)
Source : spécification « modèle de données et droits par rôle » validée par l'utilisateur (entités KBIO SARL, KBIO SAS ; RIAL TECH entité à part ; taux EUR/DJF saisi à la main ; factures clients légales émises par l'application ; commandes validées par la direction, seuil 0 ; TVA en retard après 1 mois ; hors ligne = formulaire + consultation équipements ; pas d'accès externes en V1).
- Migration `0020_v1_decisions` (+ down testé) :
  - **Approbation des commandes réservée à la direction** (et admin), quel que soit le montant ; l'envoi d'une commande approuvée reste ouvert à la direction et à la finance. Capacités `purchases.approve` (admin, direction) et nouvelle `purchases.send` (admin, direction, finance) ; `docs/PERMISSIONS.md` régénérée.
  - **TVA récupérable** : table `vat_recoveries` (une ligne par facture fournisseur validée avec TVA ; absence de ligne = « à récupérer » ; statuts à récupérer → déclarée (période AAAA-MM obligatoire) → récupérée (date ≥ date de facture) ou non récupérable). RLS = finances du projet de la facture (lecture `fin_read`, écriture admin/finance).
  - **Probabilité par défaut selon l'étape** (`app.stage_default_probability`) : détectée 10, qualifiée 25, Go/No-Go 25, consultation 40, chiffrage 40, offre envoyée 50, négociation 75, gagnée 100, perdue/abandonnée 0. Une probabilité saisie à la main est conservée au changement d'étape (sauf clôture). Reprise : opportunités ouvertes sans probabilité. *Hypothèse : 40 % pour consultation et chiffrage (étapes absentes de la grille validée).*
- Écrans : **Business › Opportunités › Kanban** (colonnes des étapes ouvertes, pondéré par devise sans addition, glisser-déposer vers une étape autorisée ou « Changer d'étape » au clavier, motif / décision Go demandés comme sur la fiche) ; **Finances › TVA à récupérer** (montants par devise, retard au-delà d'1 mois, mise à jour du statut, filtre « afficher aussi récupérées ») ; **Aujourd'hui** : bloc « TVA à récupérer en retard » (rôles finance).
- Non fait (en attente) : numérotation légale continue des factures clients par entité — à faire après validation des mentions et de la numérotation par l'expert-comptable (France et Djibouti). Planning type Gantt et tableau achats éditable façon Excel : lots suivants.
- Tests : unit TVA +2 ; db décisions V1 +5 (probabilités, TVA éligibilité/période/date/RLS), finance et factures en lignes adaptés (approbation direction) ; E2E nouveau `v1.spec.ts` 2 (Kanban, TVA + Aujourd'hui), lot 3 adapté (finance ne voit plus « Approuver », direction approuve, finance envoie), axe +2 pages (Kanban, TVA). `npm test` 234/234, E2E 28/28 (+1 ignoré : messagerie, serveurs locaux), lint, typecheck, build OK.

## Sites du projet — livré (2026-12-06)
- Fiche projet › Synthèse : les sites rattachés s'affichent en étiquettes ; un gestionnaire du projet (admin, direction, chef de projet responsable) peut **rattacher** un site existant ou le **retirer** (projet non clôturé). Même donnée que l'onglet Sites des bases GMAO ; les listes de sites du projet (journal, réserves, interventions) se limitent aux sites rattachés dès qu'il y en a au moins un.
- Tests : db +1 (gestionnaire seul, autre espace invisible) ; E2E lot 1 étendu (création du site, rattachement, retrait). `npm test` 235 passés / 7 ignorés (messagerie : serveurs locaux), E2E 28/28 (+1 ignoré), lint, typecheck, build OK.

## Audit et organisation en dix pages — livré (2026-12-06, branche `audit-dix-pages`)
Détail des écarts, doublons et décisions : `docs/AUDIT-2026-12-06.md`.
- Menu : dix pages dans l'ordre validé (Achats indépendant, Terrain/Inbox/Assistant dans le menu principal), Paramètres à part. Composant d'onglets unique `ViewTabs` (un ou deux niveaux) utilisé par Business, Projets, Biomédical, Achats, Finances, Ressources.
- Aujourd'hui : Briefing → Décisions attendues + **Alertes** (liste unique triée : réserves, risques, jalons dépassés, créances, TVA, commercial, maintenance, Inbox) → Actions → Portefeuille ; chiffre clé « Alertes » ; bloc Jalons supprimé (doublon du portefeuille) ; favoris masqués si vides ; message « Agenda lot 5 » retiré.
- Business : Pipeline (Kanban par défaut), Prospects & appels d'offres, **Consultations** et **Offres** transverses ; anciennes adresses (`view=opportunities|tenders|fx`) conservées/redirigées.
- Projets : onglets Portefeuille, Planning, **Journal de bord**, **Actions** (Fait / +1 j / +7 j / Modifier), **Risques** (risques + réserves), tous projets sous RLS.
- Achats : **Comparateur de devis** (migration `0021_quote_costs` + down testé : `acquisition_amount` nullable = calcul depuis les lignes, `transport_amount`, `options_amount` ; recalcul immédiat côté client par `rankCosts`, enregistrement en quittant la cellule, contre-valeur par taux daté), Commandes (grille existante), **Fournisseurs**, **Taux de change** (seul endroit). Factures fournisseurs retirées d'Achats (doublon de Finances).
- Finances : Trésorerie (vue d'ensemble, paiements, banque) / Facturation (créances, fournisseurs, TVA, clôtures) / Rentabilité (contrats, engagements, marge) — indicateurs de trésorerie et de marge séparés.
- Biomédical : Inventaire (parc par défaut, bases GMAO, stock) / Interventions (réalisées, maintenance) / **Qualification** (MES, contrôles, autorisations). Type `controle` libellé « Qualification / contrôle ».
- Ressources : Annuaire (organisations, contacts, sites) / Équipes (RH) / **Documents** (pièces Inbox rattachées, PV, liens externes).
- Tests : unit comparateur +3, db `quote-costs` +1 ; E2E adaptés (adresses Achats/taux, axe +13 pages). `npm test` 242 passés / 7 ignorés, lint, typecheck, build OK ; captures de toutes les pages sur base fictive. E2E complets non relancés dans cette session.

## Restes connus lot 7 (non bloquants)
- Thème sombre non couvert par le scan d'accessibilité automatisé.

## Lot 6 — livré
- Migration `0007_ai_reporting` (+ down testé) : `ai_settings` (désactivé par défaut ; activation impossible sans autorisation d'envoi de données donnée par un admin, horodatée ; retrait ⇒ désactivation), `ai_runs` (journal en ajout seul : usage, modèle, jetons, cache, coût estimé, outils, sources, erreur), `project_reports` (instantané sourcé, validé ⇒ figé), `risks.source_activity_id`, `inbox_items.ai_extraction`.
- Rapport projet sourcé **sans IA** : chiffres recalculés (journal, décisions, actions ouvertes/en retard/terminées/créées, risques ouverts/critiques, réserves bloquantes, jalons en retard/à 30 j), sections citant chaque enregistrement (type, date, lien), liens action/risque ↔ entrée de journal, données manquantes signalées ; onglet Reporting, impression/PDF navigateur, validation.
- Journal : « Créer un risque » depuis une entrée (comme l'action). Aujourd'hui : risques critiques les plus récents en premier ; lien « Briefing du jour » si IA disponible.
- Assistant IA (`/assistant`, Anthropic Claude via SDK officiel) : outils typés en lecture seule sous RLS (recherche, synthèse projet, finances si habilité, mes priorités, proposition d'action), réponse citée [Sn] → lien vers la source, citations inventées neutralisées, action proposée avec diff et confirmation explicite. Briefing du jour. Synthèse IA d'un rapport (faits numérotés uniquement). Extraction de documents de l'Inbox (PDF/image/texte, sortie structurée) en proposition non validée, codes projet et montants contrôlés.
- Garde-fous : coordonnées masquées avant envoi, documents/emails/saisies encadrés comme données non fiables, plafond mensuel de jetons par espace, refus du modèle et erreurs journalisés, aucune validation clinique par l'IA. Paramètres → Assistant IA : autorisation, activation, plafond, consommation, coût estimé, journal des appels.

## Tests exécutés (2026-12-05, lot 6)
- `npm test` : 166/166 ✅ dont unit rapport 3 (chiffres, citations datées, données manquantes), unit garde-fous 4 (masquage, balise non fiable, citations, coût), db IA 11 **contre un faux serveur local de l'API Messages via le SDK officiel** (désactivé par défaut, admin seul, autorisation obligatoire et retrait ; aucun appel sans clé/autorisation ; rapport sourcé + RLS ; synthèse : modèle simple, cache, coordonnées masquées, injection encadrée, citation inventée neutralisée, appel journalisé et immuable ; rapport validé figé ; assistant : outils sous RLS, finances refusées au technicien, outil inconnu en erreur, action seulement proposée ; refus et erreur fournisseur journalisés ; plafond ⇒ bloqué sans appel ; extraction PDF structurée non appliquée, privée).
- `npm run test:e2e` : 16/16 ✅ dont recette 6 (journal → action et risque liés → Aujourd'hui → rapport sourcé → source ouverte → validation figée ; IA : indisponible par défaut, activation refusée sans autorisation, briefing cité, action proposée puis créée après confirmation, synthèse de rapport, journal des appels, désactivation). Nettoyage ajouté aux E2E lots 1 et 6 (actions closes en fin de parcours).
- lint ✅ · typecheck ✅ · build ✅.
- **Non testé : API Anthropic réelle** (aucune clé fournie ; aucun appel payant effectué).

## Restes connus lot 6 (non bloquants)
- Activation réelle : fournir `ANTHROPIC_API_KEY` côté serveur, puis Paramètres → Assistant IA (autorisation + activation). Premier essai réel à faire par l'utilisateur (coût).
- Pas d'historique de conversation (une question = une exécution) ; pas de dictée vocale ; pas d'OCR hors IA.
- Extraction : affichée en proposition ; pré-remplissage automatique des formulaires (facture, devis, équipement) non fait.
- Rapport : export PDF via l'impression du navigateur ; pas d'envoi automatique ni de planification.
- Coût affiché = estimation à partir des tarifs publics codés (`src/lib/ai/guard.ts`).

## Tests exécutés (2026-12-05, lot 5)
- `npm test` : 148/148 ✅ dont db Inbox 10 (idempotence fichier/note/.eml, type refusé, confidentialité avant rattachement, projet modifiable requis, provenance immuable, liens externes, brouillons figés, secrets inaccessibles), db messagerie 7 **contre de vrais serveurs locaux** Dovecot IMAP + smtp-server (mauvais mot de passe, test réel, synchro filtrée avec doublon de Message-ID, curseur, UIDVALIDITY changée sans doublon, panne réseau ×3 puis restauration, envoi unique, déconnexion/reconnexion), unit (chiffrement 3, suggestions 6, configuration/erreurs 3).
- `npm run test:e2e` : 14/14 ✅ dont recette 5 (fichier → suggestion → validation → original retrouvé dans le projet → ré-import sans doublon ; messagerie : erreur d'authentification visible, connexion, synchro filtrée sans doublon, réponse envoyée après confirmation, déconnexion). Route planifiée vérifiée (401 sans/mauvais secret, exécution avec secret).
- lint ✅ · typecheck ✅ · build ✅.
- Non testé : serveur Hostinger réel (aucun identifiant fourni ; à faire par l'utilisateur depuis Inbox → Gérer la connexion).

## Restes connus lot 5 (non bloquants)
- Drive, Asana, Google Agenda : liens manuels par projet uniquement ; synchronisation API non activée (identifiants OAuth/jeton requis).
- Messages envoyés non copiés dans le dossier « Envoyés » IMAP ; pièces jointes à l'envoi non gérées.
- Extraction du contenu des PDF importés : proposition IA au lot 6 (Excel : import en 2 étapes existant).
- Passage planifié : à configurer au déploiement (`CRON_SECRET` + planificateur).

## Tests exécutés (2026-12-05, lot 4)
- `npm test` : 119/119 ✅ (dont db biomédical 11 : code/doublon, RLS finance/autre tenant, plans, idempotence `client_uuid`, critère sans source refusé, résultat obligatoire, signatures immuables, validation par rôle + verrou + plan recalé, autorisation bloquée par réserve puis accordée, non conforme jamais autorisé, stock ; unit biomédical 7).
- `npm run test:e2e` : 12/12 ✅ dont recette 4 (import CSV avec doublon ignoré → technicien hors ligne : brouillon avec équipement, réserve bloquante, signature → retour réseau, synchro, une seule intervention → validation qualité → PV PDF → autorisation refusée (réserve) → levée avec preuve → autorisation ; lecture sans action). Correctifs de robustesse E2E lots 1/3 (pagination des listes, re-rendu après import).
- lint ✅ · typecheck ✅ · build ✅.

## Restes connus lot 4 (non bloquants)
- OCR de plaque signalétique : lot 6. Import : doublons ignorés (pas de mise à jour d'équipements existants).
- ~~Réservation de pièces non implémentée~~ : fait (0018).
- ~~Une autorisation accordée n'est pas révoquée automatiquement~~ : fait (suspension automatique, 0017).
- Scan QR caméra selon navigateur (BarcodeDetector) ; saisie du code en repli. Photos WebP non intégrées au PV (JPEG/PNG oui).

## Tests exécutés (2026-12-04, lot 3)
- `npm test` : 101/101 ✅ (dont unit finance 8 : indicateurs sans double comptage en 2 devises, rapprochement, relevés ; db finance 11 : flux achats et rôles, réception, technicien, immutabilité/doublons de factures, affectations, avoirs, budget verrouillé, clôture, autre tenant).
- `npm run test:e2e` : 11/11 ✅ dont recette 3 (commande USD → approbation finance → réception partielle → contrat + budget validé → factures client EUR / fournisseur USD → paiement partiel → KPI vérifiés au centime → créance + relance → banque : import, ré-import dédoublonné, rapprochement), technicien sans achats/finances, lecture sans édition.
- lint ✅ · typecheck ✅ · build ✅.

## Restes connus lot 3 (non bloquants)
- ~~Factures saisies en en-tête (HT/TVA), sans lignes détaillées~~ : fait (0019) ; extraction PDF au lot 6.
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
- ~~Association projet ↔ sites : pas d'écran d'édition~~ : fait (2026-12-06, synthèse du projet).
- Favoris et vues enregistrées : non faits (filtres persistants faits) — à ajouter au lot 7 UX.
- Dictée/transcription vocale du journal : lot 6 (IA). Création de tâche Asana : lot 5.
- Les E2E écrivent des données fictives `[FICTIF]` dans la base de dev ; en CI, base dédiée.

## Tests exécutés (2026-12-04, lot 0)
- `npm run test` : unit 11/11 ✅, db 13/13 ✅ (isolation inter-tenant, rôles, entité, colonnes sensibles, audit immuable).
- `npm run lint` ✅ · `npm run typecheck` ✅ · `npm run build` ✅.
- Smoke navigateur (Playwright, manuel) : connexion admin, création d'entité, audit, technicien → 404 sur finance/paramètres, vue mobile, mauvais mot de passe ✅.

## Décisions / hypothèses
- ADR 0001 : auth intégrée au lieu de Supabase Auth (Supabase local impossible dans l'environnement). Réversible.
- Statut 404 : corrigé au lot 7 (vrai 404).
- Messagerie `kbio-conseil.com` hébergée chez Hostinger : connecteur IMAP/SMTP standard (décision utilisateur 2026-12-05) à la place de Gmail OAuth.
- Assistant IA : Anthropic Claude (décision utilisateur 2026-12-05) ; désactivé par défaut, autorisation d'envoi de données par un admin par espace.

## Blocages
- Vercel / base PostgreSQL de staging : accès non fournis.
- Stockage objet : adaptateur S3 prêt ; bucket et identifiants non fournis.
- Clé API Anthropic non fournie : IA testée uniquement contre un faux serveur local.

## Prochaine tâche
Fusionner `audit-dix-pages`, puis redéployer sur le VPS (`deploy/install-vps.sh` ; la migration 0021 s'applique au démarrage). Numérotation légale des factures : livrée (règle standard, à confirmer par l'expert-comptable, voir plus bas).

Mise en ligne staging (après accord) : fournir accès Vercel + PostgreSQL UE + bucket S3 privé UE et identifiants. Ensuite : essais réels Hostinger et Anthropic par l'utilisateur.

## Intégration du patch « audit dix pages » (2026-12-06)
- Patch appliqué tel quel (commit 90b268e, migration 0021). Correctifs : `Card` transmet son `id` (les ancres d'Aujourd'hui, ex. tuile Alertes → `#alertes`, ne menaient nulle part) ; 5 E2E alignés sur la nouvelle organisation (libellé « Qualification / contrôle », alertes regroupées dans Aujourd'hui, factures fournisseurs dans Finances › Facturation, santé et marge dans Rentabilité, en-tête « Projets » du planning).
- ~~La frise Planning n'affiche que les 100 premiers projets actifs, sans signaler les autres~~ : fait — 200 projets au plus, total réel affiché et avertissement « N affichés sur M, filtrez par entité » au-delà. L'E2E planning échoue sur une base de dev chargée (144 projets actifs) ; défaut antérieur au patch.
- Tests : `npm test` 249/249 ; E2E 32/33 (planning, ci-dessus) ; lint, typecheck, build OK.

## Terrain ouvert à la direction (2026-12-06, décision utilisateur)
- `field.use` : admin, **direction**, chef de projet, technicien (finance et lecture : non). Aucun changement en base (`app.bio_write` incluait déjà la direction). Vérifié : la direction voit Terrain dans le menu et ouvre la fiche ; la finance non. Test unitaire +1.

## Paie et frise — corrections utilisateur (2026-12-06)
- **Paie** (migration `0022_payroll`, + down testé) : un bulletin / versement de paie n'est plus une facture fournisseur, ni une ligne de commande, ni une organisation. `payroll_runs` (entité, mois, référence, montant à décaisser = nets + charges) et `payroll_payments` (date, montant, banque) ; reste à payer contrôlé ; rapprochement bancaire (`bank_transactions.payroll_payment_id`). Accès : admin, direction (lecture), finance ; écriture admin, finance. Coût des projets : inchangé, par les affectations RH (aucun double comptage).
- Écran **Finances › Trésorerie › Paie** : versements par mois, paiements, reste à payer par devise, saisie et suppression contrôlées. Les paiements de paie sont proposés au rapprochement bancaire.
- **Reprise des saisies erronées** : bouton **Requalifier en paie** (Finances › Fournisseurs et fiche facture ; admin, finance), avec confirmation. Crée la paie (mois de la facture, montant TTC, entité du projet), reprend paiements et rapprochements, annule la facture (conservée pour la trace) et la commande liée (réceptions retirées), archive l'organisation si elle ne sert plus. Mois clôturés respectés. Paiement partagé avec d'autres factures : refus explicite.
- Correctif : retirer toutes les réceptions d'une commande reçue la ramène à « envoyée » (transition auparavant refusée).
- **Frise (planning)** : libellés dans leur colonne (2 lignes, texte complet au survol), mention « dépassé de N j » sous le libellé, graduations espacées (10 libellés au plus), zoom adapté à la durée (trimestres au-delà de 13 mois), marge autour des jalons extrêmes.
- Tests : db paie +2, unit frise +2, E2E `payroll.spec.ts` (saisie erronée → requalification → paie soldée ; organisation hors annuaire ; technicien sans accès). `npm test` 254/254 ; E2E 33/34 (planning : limite de 100 projets, antérieure, voir plus haut) ; lint, typecheck, build OK.
- Planning global : jusqu'à 200 projets, total réel dans l'en-tête, avertissement au-delà (plus aucun projet masqué en silence). E2E interfaces + lot 7 (dont accessibilité) : 8/8.

## Code projet libre — livré (2026-12-07, retour utilisateur)
- Le code projet accepte toutes les formes (minuscules, espaces, accents, ponctuation, ex. « Novair - Som ») ; plus de mise en majuscules automatique. Contraintes restantes : non vide, 100 caractères max, unique par espace.
- Migration `0023_free_project_code` (+ down, NOT VALID pour conserver les codes libres existants) ; validation Zod (`defs.ts`) et outil IA `code_projet` (recherche insensible à la casse) alignés.
- Code auto `ENTITÉ-AAAA-NNN` inchangé si le champ est laissé vide. Autres codes (entités, équipements, outillage) non modifiés.

## Comparateur de devis — recette E2E (2026-12-07)
- `tests/e2e/comparator.spec.ts` : deux devis EUR importés → moins-disant affiché ; transport saisi → moins-disant et écart recalculés, enregistrés (persistent au rechargement) ; montant invalide refusé ; acquisition forcée puis « revenir au calcul » ; profil lecture sans cellule modifiable. 1/1.

## Numérotation légale des factures clients — livré (2026-12-07)
- Migration `0025_invoice_numbering` (+ down testé) : numéro attribué à la validation, série continue par entité, par type et par année d'émission : `FA-<ENTITÉ>-<AAAA>-00001`, avoirs `AV-<ENTITÉ>-<AAAA>-00001`. Ni trou (brouillon supprimé ou validation échouée : aucun numéro consommé) ni doublon (validations concurrentes sérialisées), numéro figé une fois validé ; annulation = numéro conservé.
- Brouillon client : numéro vide → `PROV-…` ; une référence saisie est gardée (« réf. provisoire ») après validation. Factures fournisseurs : numéro du fournisseur, obligatoire. Les factures clients déjà validées gardent leur numéro.
- À confirmer avec l'expert-comptable (réglable) : format et préfixes ; série annuelle (sinon continue) ; date d'émission antérieure à la dernière facture numérotée aujourd'hui acceptée (option : l'imposer ≥, ou = date de validation).
- Tests : db `invoice-numbering` 5/5 (séquence, référence conservée, immuabilité, pas de trou après suppression ou échec, séries par année/entité/avoir, numéro déjà porté jamais réattribué, 6 validations concurrentes → 1..6, fournisseur, droits sur les compteurs) ; E2E lot 3 adapté (numéro légal dans les créances et la relance).

## Aujourd'hui en tableau de bord — livré (2026-12-08, retour utilisateur)
- `/today` = **Tableau de bord** : 4 tuiles selon le rôle (Ma semaine — anneau faites/prévues et écart vs semaine dernière ; Encaissé du mois — finance.view, devise principale, histogramme 6 mois, tendance vs mois précédent à date ; Pipeline pondéré — business.view, montant × probabilité par étape, probabilités absentes comptées 0 et signalées ; Santé des projets — barre critique/vigilance/conforme), « Mes 3 priorités du jour » (un seul geste : Fait / Traiter / Approuver / Décider / Valider / Relancer ; compteurs vers le détail), Portefeuille en cases colorées avec motif, frise « Les 14 prochains jours » (jalons, commercial, maintenance, agenda si connecté), Créances échues par ancienneté (finance.project).
- `/today?vue=tout` = **Tout le détail** (anciennes sections : décisions, alertes, actions, agenda, portefeuille, favoris).
- Aucune addition entre devises (devise principale + « autres devises »). Couleurs par jetons (mode sombre), statuts toujours libellés.
- Performance : jalons / risques / réserves filtrés avant jointure (CTE matérialisées) — page 6,8 s → 1,1 s sur la base de dev chargée par les E2E (le contrôle RLS `project_ok` était évalué 12 800 fois).
- Tests : `today.test.ts` (7 helpers) ; E2E `today.spec.ts` (admin : tuiles/sections, ≤ 3 priorités, 14 jours ; technicien : ni encaissements, ni pipeline, ni créances) ; E2E existants basculés sur `?vue=tout` ; axe sur les deux vues. Capture : `docs/aujourdhui-tableau-de-bord.png`.

## Tableaux de bord des rubriques — livré (2026-12-08, retour utilisateur « même format »)
- Business, Projets, Biomédical, Achats, Finances s'ouvrent sur un onglet **Tableau de bord** (4 tuiles, « À faire maintenant » ≤ 5 lignes à un geste, 1–2 graphiques) ; anciennes vues conservées : `?view=pipeline`, `?view=liste` (ou toute recherche/filtre), `?view=parc` (ou recherche/filtre), `?view=comparateur`, `?view=tresorerie`.
- **Inbox** (2026-12-08) : onglet Tableau de bord par défaut — À traiter (ancienneté, > 7 j signalés), Reçus 30 j (histogramme 14 j, tendance vs 30 j précédents), Rattachés 30 j (taux sur les éléments triés), Réponses en attente (échecs en rouge) ; « À faire maintenant » (messagerie en erreur → Reconnecter, brouillons en échec → Réessayer, plus anciens à traiter → Valider/Traiter) ; arrivées par source ; suggestions par niveau de confiance. Listes : `?view=a_traiter|rattache|ignore|brouillons` (une recherche ouvre « À traiter »). Barre messagerie et import conservés.
- **Terrain** (2026-12-08) : tuiles (interventions terminées du mois + 8 semaines, brouillons synchronisés, en attente de validation, heures 30 j) au-dessus du formulaire hors ligne, puis « Mes interventions en cours » (Terminer / Ouvrir) et répartition par type 90 j. Pas d'onglet : la copie hors ligne de `/field` (service worker) contient toujours le formulaire. Dépôt de fichier (Inbox) pour les rôles qui y ont accès.
- **Ressources** (2026-12-08) : onglet Tableau de bord par défaut — Organisations (ajouts 30 j), Contacts (sans email ni téléphone signalés), Sites (sans emplacement), Équipe (droits RH : effectif, charge moyenne du mois, surchargés > 100 %) ou Documents 30 j sans droits RH ; « À faire maintenant » (rééquilibrer une surcharge, confirmer une mission prévue sous 14 j, examiner une fin de contrat sous 45 j, compléter un contact injoignable, ajouter un contact à une organisation qui n'en a pas) ; organisations par type ; documents récents ; charge de l'équipe (< 50 %, 50–100 %, > 100 %). Annuaire : `?tab=organizations` (ou toute recherche/filtre). Aucun salaire affiché.
- **Assistant** (2026-12-08) : tuiles (état de l'IA et motif si indisponible, jetons du mois de l'espace avec anneau du plafond, mes demandes 30 j avec histogramme 14 j, taux de réponses abouties) au-dessus de la zone de question inchangée ; puis « Mes dernières demandes » (usage, statut, jetons — le texte des questions n'est pas conservé) et répartition par usage. Aucun appel IA déclenché par l'affichage.
- **Paramètres** (2026-12-08) : `/settings` = Tableau de bord (n'est plus une redirection vers Entités) ; onglets avec onglet courant signalé. Tuiles selon les droits : Membres actifs (invitations en attente, inactifs > 90 j) — admin ; Entités juridiques (devises, fiches incomplètes) — admin, direction ; Modifications 7 j (journal d'audit, histogramme 14 j) — admin, direction ; État de l'IA (part du plafond de jetons) — admin. « À faire maintenant » : IA à configurer, invitations expirant sous 3 j, entités incomplètes, membres inactifs ; membres par rôle ; modifications par table (7 j). Aucun secret ni salaire.
- **Recherche** (2026-12-08) : sans requête, tableau de bord — éléments consultables (selon les droits, RLS), projets (actions ouvertes), équipements (interventions), modifiés 7 j (histogramme 14 j) ; derniers éléments modifiés ; contenu par type (liens vers chaque liste). Avec requête : résultats inchangés + filtre par type (`&type=`, puces avec nombres).
- **Agenda** (2026-12-08) : `/today/agenda` ouvre sur 4 tuiles — rendez-vous du jour et prochain, 7 prochains jours (histogramme par jour), temps réservé 7 j (évènements horaires ; journées entières comptées à part), état de la connexion (lecture, dernière lecture réussie, erreur) ; « — » si aucun agenda connecté. Liste des rendez-vous et carte de connexion inchangées. Lecture seule.
- **Documents** (Ressources › Documents, 2026-12-08) : tuiles (documents rattachés et nombre de projets, ajoutés 30 j avec histogramme 8 semaines, PV d'intervention, en attente de rattachement dans l'Inbox — ou liens externes sans accès Inbox) ; projets les plus documentés ; répartition par type (pièce reçue, PV, lien) ; puis « Tous les documents » (liste inchangée). Une recherche ou une page > 1 n'affiche que la liste.
- **Fiche projet** (2026-12-09) : l'onglet Synthèse s'ouvre sur 4 tuiles — jalons atteints / total (anneau, prochain jalon, dépassés), actions ouvertes (bloquées, en retard), risques ouverts (critiques ≥ 15, réserves bloquantes), journal 30 j (histogramme 8 semaines) ; « À faire maintenant » (lever une réserve bloquante, replanifier un jalon dépassé, traiter une action en retard, atténuer un risque critique) ; échéancier des prochains jalons ; puis informations, sites, journal récent et historique des statuts (inchangés).
- **Fiche équipement** (2026-12-09) : 4 tuiles — état (garantie, réserves bloquantes), prochain préventif (en retard / bientôt), interventions 12 mois (histogramme mensuel, correctives), arrêt 12 mois (heures d'arrêt, passages en atelier) ; « À faire maintenant » (lever une réserve bloquante, planifier un préventif en retard, valider une intervention terminée — droits validation, suivre l'atelier, remplacer un accessoire périmé/manquant/défectueux) ; interventions par type ; puis la fiche détaillée inchangée. Aucune requête supplémentaire (heures d'arrêt ajoutées à l'historique).
- **Fiche intervention** (2026-12-09) : 4 tuiles — avancement du dossier (étapes vérifiées sur les données : équipements, résultat, check-lists obligatoires si présentes, réserves bloquantes levées, signature, terminée, PV, validation ; anneau), contrôles (points faits / total, non conformes, mesures), réserves ouvertes (bloquantes), temps passé (heures intervenants ou durée, sorties et réservations de pièces) ; « Pour clôturer » = étapes manquantes avec lien vers la section ; résultat par équipement. Sections et décisions inchangées (ancres ajoutées).
- Fiche opportunité › Synthèse — tableau de bord (2026-12-09) : tuiles étape (anneau d'avancement dans le pipeline, décision Go/No-Go), montant pondéré (« — » si montant ou probabilité manquent), échéance de remise, réponses fournisseurs ; « À faire maintenant » (Go/No-Go, remise ≤ 7 j, prochaine action en retard, consultations en retard, pièces du dossier manquantes pour l'étape atteinte, conversion en projet) ; panneau Dossier (6 pièces vérifiées) + fournisseurs par statut. E2E `dash-opportunity.spec.ts`.
- Fiche commande `/purchases/orders/[id]` (nouvelle, 2026-12-09) — tableau de bord : montant commandé HT (contre-valeur projet au taux daté), réception en valeur (anneau), facturé validé (profils finances uniquement, sinon « — »), délai depuis la commande ; « À faire maintenant » (lignes à saisir, approbation, envoi, lignes à réceptionner, taux non daté, facturé au-delà de la commande, factures brouillon, facture attendue) ; flux d'achat vérifié + réception par ligne ; puis la carte commande (composant `PoCard` partagé avec l'onglet Achats) et les factures rattachées. Liens vers la fiche depuis l'onglet Achats, la grille Achats, le tableau de bord Achats et Aujourd'hui. E2E `dash-po.spec.ts`.
- Fiche facture `/finance/invoices/[id]` — tableau de bord (2026-12-09) : montant TTC (contre-valeur projet au taux daté), encaissé/payé (paiements affectés, anneau réglé), reste dû TTC (TTC − paiements − avoirs validés, comme les créances), échéance (+ statut TVA récupérable côté fournisseur) ; « À faire maintenant » (écarts avec la commande, échéance à renseigner, validation du brouillon, relance client avec brouillon de texte à copier — aucun envoi —, paiement fournisseur en retard, échéance ≤ 7 j, TVA à récupérer en retard, taux non daté) ; cycle de la facture + répartition réglé / avoirs / reste dû, derniers paiements et avoirs. Remplace les 4 cartes de montants. E2E `dash-invoice.spec.ts`.
- Finances › TVA récupérable — gestion complète (2026-12-09) : tableau de bord (TVA restant à récupérer dont en retard, déclarée non remboursée, récupérée 12 mois, part récupérée ; « À faire maintenant » : TVA en retard à déclarer, déclaration du mois écoulé à préparer, périodes déclarées depuis > 3 mois sans remboursement ; récupérations sur 6 mois et suivi par période récupéré / déclaré) ; filtres statut (à traiter, chaque statut, toutes) et période de déclaration ; mise à jour groupée sur sélection (`setVatRecoveryBulkAction` : déclarer sur une période, récupérée à une date, non récupérable, remise à récupérer ; factures fournisseur validées avec TVA uniquement, notes conservées). TVA des notes de frais suivie depuis le 2026-12-10 (voir ci-dessous). E2E `dash-vat.spec.ts`, `v1.spec.ts` adapté.
- Finances › TVA — « TVA pas encore récupérable » (2026-12-09, retour : TVA d'une commande non visible) : la rubrique ne suit que les factures fournisseur validées ; elle signale désormais en amont la TVA des commandes approuvées/envoyées/reçues non encore facturées (part non facturée × taux des lignes), des factures fournisseur en brouillon, et des factures validées à 0 % dont les lignes de commande portent un taux. E2E `dash-vat.spec.ts` (3e test).
- Paie détaillée par personne et par projet (2026-12-09, retour utilisateur ; migration 0026) : lignes de paie par salarié (`payroll_lines` : brut, charges, autres coûts, net ; un salarié de l'entité de la paie, une fois par paie), préremplissage depuis les taux de coût RH du mois dans la devise de la paie ; fiche `/finance/payroll/[id]` (coût employeur, net versé, montant à décaisser avec écart signalé, reste à payer ; répartition par projet). Répartition projet calculée depuis les affectations RH du mois (aucune double saisie ; reste « Hors projet »). Consultants externes : facture fournisseur rattachée à une personne externe (`invoice_people`, depuis la fiche facture). Vue Finances › Paie refondue : **Par personne** (défaut ; salariés et consultants, puces par projet), **Par projet** (coût salarié + consultants HT, personnes), **Versements** (ancienne liste, lien vers la fiche, détaillée ou non) ; période du/au mois ; « À compléter » (factures de consultants non rattachées, paies non détaillées). Droits `hr.costs` (lecture), admin/finance (saisie). E2E `payroll-detail.spec.ts`, `payroll.spec.ts` adapté ; `payroll.test.ts` (3).
- Finances › TVA — notes de frais (2026-12-10, retour utilisateur ; migration 0027) : la TVA d'une note de frais approuvée ou remboursée entre dans le même suivi que les factures fournisseur (statuts, période, sélection groupée, retards, Aujourd'hui, tableau de bord) ; filtre « Pièce » (factures / notes de frais) ; note soumise avec TVA signalée dans « TVA pas encore récupérable ». Lien vers les notes de frais du projet. Base commune : vue `vat_items`. Tests : `v1-decisions.test.ts` (note de frais), E2E `dash-vat.spec.ts` (4e test).
- Fiche note de frais `/finance/expenses/[id]` (nouvelle, 2026-12-10) — tableau de bord : montant TTC (HT + TVA, contre-valeur projet au taux daté), TVA récupérable (statut du suivi, retard), remboursement (statut ou date, délai depuis la dépense, attente > 30 j signalée), notes de la même personne sur 12 mois (histogramme, non remboursé, autres devises signalées) ; « À faire maintenant » (indiquer la personne, approuver/rejeter, rembourser, déclarer la TVA en retard, taux non daté) ; cycle de la note + répartition par catégorie ; détail. Actions sur la fiche : modifier (soumise), approuver/rejeter/rembourser, suivi de TVA. Liens depuis l'onglet Finances du projet (« Fiche › »), la liste TVA et « TVA pas encore récupérable ». Pas de justificatif : la colonne `document_id` n'est alimentée par aucun écran (non affiché). E2E `dash-expense.spec.ts`.
- Fiche paie `/finance/payroll/[id]` — tableau de bord (2026-12-10) : coût employeur (évolution vs paie précédente de l'entité, histogramme des dernières paies), net versé (anneau des nets renseignés), payé (anneau du montant à décaisser, écart détail/montant), reste à payer (échéance, retard) ; « À faire maintenant » (détailler, salariés de l'entité absents — même règle que le préremplissage —, nets à renseigner, écart à vérifier, coût hors projet à affecter, reste à payer, paiements non rapprochés en banque) ; cycle de la paie + structure du coût (brut / charges / autres). Lignes et répartition par projet inchangées (ancre `#paie-lignes`). E2E `payroll-detail.spec.ts` complété.
- Aujourd'hui › frise 14 jours — navigation (2026-12-10, retour utilisateur) : chaque jour est un lien (`?jour=`) qui affiche tous ses éléments (jalons, y compris atteints, échéances commerciales, maintenances, agenda) ; périodes précédente / suivante de 14 jours (`?cal=`) et retour à aujourd'hui ; les éléments sont chargés pour la période affichée (et non plus seulement à partir d'aujourd'hui). Agenda connecté chargé de J−31 à J+92 (auparavant 8 jours seulement : les jours 9 à 14 de la frise n'affichaient aucun rendez-vous) ; au-delà, mention explicite. E2E `calendar-days.spec.ts`.
- Règles communes : données réelles, devise principale sans addition entre devises, absence de données ≠ zéro, CTE matérialisées sur les tables à RLS projet, pas de débordement mobile.
- Constat sur les données de démo : aucune opportunité ouverte n'a de montant estimé → pipeline pondéré « — » avec avertissement.
- Tests : E2E `dash-*.spec.ts` (5), axe étendu aux nouvelles vues ; suite complète 45 tests (1 échec axe corrigé puis lot7 + mobile + dash 15/15).

## Fichiers : import / export / dépôt sur toutes les listes — livré (2026-12-08, retour utilisateur)
- Barre « Fichiers » (composant unique `DataMenu`) sur Achats, Business, Projets (listes et onglets de la fiche projet), Ressources, Finances, Biomédical (dont bases GMAO) :
  - **Exporter** Excel (.xlsx), CSV (BOM UTF-8, « ; », lisible par Excel FR), PDF (A4 paysage, en-tête répété) : lignes visibles par l'utilisateur (RLS), non archivées, ≤ 5 000 ; références et listes exportées en libellés lisibles.
  - **Importer** Excel / CSV : modèle téléchargeable (feuille d'aide : obligatoire, valeurs admises) ; ligne d'en-tête et colonnes détectées par titre, association corrigeable ; contrôle ligne à ligne (nombres FR/EN, dates JJ/MM/AAAA, ISO, série Excel, oui/non, listes, références par code/libellé, ambiguïté refusée) puis **même action que le formulaire** (validation zod, permissions, RLS, historique) ; rien n'est écrit avant confirmation ; lignes en erreur listées et ignorées ; fichier source conservé (documents, provenance).
  - **Déposer un document** (PDF, Word, Excel, CSV, photos, .eml) → K'Inbox (rattachement validé ensuite, original conservé).
- Exclusions volontaires : RH/paie (données sensibles) ; factures/paiements/commandes en export seul (numérotation légale, flux contrôlés) ; équipements : import de parc existant (doublons) ; pièces non exportées par base (pas de colonne projet). Pas d'export Word (PDF pour imprimer, Excel pour retravailler).
- Tests : `data-io.test.ts` (9) ; E2E `data-io.spec.ts` (3 exports, modèle, import CSV avec ligne en erreur, droits lecture/technicien) ; 23 types exportés en xlsx et pdf vérifiés (HTTP 200).
