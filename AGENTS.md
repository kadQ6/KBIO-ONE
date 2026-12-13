# K’BIO ONE — Specification de développement / AGENTS.md

## 0. Mission de l’agent
Construire de A à Z une application web autonome, opérationnelle et évolutive de pilotage d'entreprise d'ingénierie biomédicale et hospitalière. Ne pas reprendre le cockpit historique. Ne pas modifier ses données, son code ou son déploiement.

- Langue UI et documents : français par défaut ; anglais disponible via i18n.
- Livrer du code fonctionnel, pas une maquette statique. Aucun bouton fictif, KPI inventé ou intégration simulée présentée comme réelle.
- Priorité : simplicité des parcours, fiabilité des données, sécurité, usage mobile et réduction des doubles saisies.
- Lire ce fichier une fois, puis uniquement les sections pertinentes pour la tâche. Inspecter le code existant avant modification. Ne pas régénérer les fichiers inchangés. Utiliser des diffs ciblés.
- Maintenir `docs/STATUS.md` (état, décisions, blocages, tests, prochaine tâche) et `docs/ARCHITECTURE.md` (contrats techniques). Ne pas répéter la spécification dans les réponses.
- Travailler par lots testables, sans demander de validation pour les choix techniques réversibles. Documenter les hypothèses. Demander confirmation avant dépenses, envois externes, opérations destructives ou déploiement production.
- Si un secret ou accès manque, implémenter l'adaptateur, signaler le blocage et poursuivre les fonctions indépendantes. Ne jamais inventer de credentials.
- Réponses courtes : changements, tests, blocages, prochaine étape. Ne pas afficher le code intégral en conversation.

## 1. Contexte métier
K’BIO intervient en France et en Afrique : ingénierie hospitalière (APS/APD/DCE, flux), audits et inventaires, fourniture de dispositifs médicaux, installation, mise en service (MES), formation, maintenance, centrales d’oxygène PSA, conseil et coordination de projets internationaux.

Utilisateurs : dirigeant polyvalent (commercial, chef de projet, acheteur, ingénieur), chefs de projet, techniciens terrain, administration/finance. Entités juridiques distinctes, pays et devises multiples. Outils conservés : Gmail, Asana, Google Drive, Google Calendar, Excel. Le logiciel doit orchestrer ces outils, non les répliquer.

Principes : un référentiel commun ; une information saisie une fois ; projet comme contexte central ; historique traçable ; actions et exceptions avant statistiques ; formulaires progressifs selon le métier ; confidentialité par entité/projet.

## 2. Stack proposée (choix initial modifiable par ADR)
- Next.js App Router + TypeScript strict, React, Tailwind CSS, shadcn/ui ; composants accessibles.
- PostgreSQL (Supabase recommandé), migrations SQL versionnées, RLS, Auth et Storage privé. Choisir une seule stratégie d'accès aux données cohérente avec RLS ; aucun secret serveur côté client.
- Déploiement : VPS Hostinger auto-hébergé (Docker Compose, `deploy/`) ; Vercel abandonné (2026-12-13) ; dev local documenté, staging distinct, CI lint/typecheck/tests/build.
- Zod pour validation ; React Hook Form ; tableaux filtrables/paginés ; exports XLSX via bibliothèque adaptée, PDF côté serveur.
- PWA mobile ; IndexedDB pour brouillons/interventions hors ligne, synchronisation explicite, idempotence et gestion des conflits.
- Jobs durables pour imports, OCR/extraction documentaire, synchronisations, rapports et alertes ; retries/backoff, quotas, journal d'erreurs. Ne pas dépendre d'une requête HTTP longue.
- IA derrière une interface fournisseur interchangeable ; sorties structurées validées, sources et contrôle humain.
- Préférer un monolithe modulaire. Ne pas introduire microservices, agents multiples ou infrastructure complexe sans besoin mesuré.

## 3. Navigation et UX
Menu principal (décision utilisateur 2026-12-06) : Aujourd'hui | Business | Projets | Biomédical | Achats | Finances | Terrain | Ressources | Inbox | Assistant. Paramètres à part, réservés aux rôles habilités. Recherche globale et bouton `+ Nouveau` persistants. Sous-rubriques : voir `docs/AUDIT-2026-12-06.md` §1. Onglets de vue : composant unique `ViewTabs`.

Routes : `/today`, `/business`, `/projects`, `/projects/[id]`, `/biomedical`, `/purchases`, `/finance`, `/field`, `/resources`, `/inbox`, `/assistant`, `/settings`.

Design : professionnel, sobre, bleu nuit / accent pétrole, fond clair, mode sombre optionnel ; typographie lisible, densité adaptée aux tableaux ; couleur réservée aux statuts. Sidebar repliable desktop ; navigation mobile courte. Favoris, vues enregistrées, filtres persistants (entité, pays, projet, période), listes/tableaux par défaut, Kanban/agenda si utiles. Détails en panneau latéral pour éviter les changements de page. États vide, chargement, erreur, hors ligne, succès explicites. Actions clavier, focus, contraste WCAG AA.

Trois expériences sur la même base : Direction (arbitrages/finance), Chef de projet (journal/planning/livrables), Terrain (mes interventions, scan, photos, formulaire, signature). Administration/finance dispose de vues et permissions dédiées. Ne pas créer trois applications indépendantes.

## 4. Modules fonctionnels

### 4.1 Aujourd'hui — cockpit décisionnel
Afficher les données réelles autorisées : actions prioritaires, validations, relances, échéances, agenda, risques, impayés, projets bloqués, trésorerie. Prioriser selon criticité, délai et impact ; expliquer le motif. Distinguer absence de données et valeur zéro. Briefing quotidien avec liens sources et date de fraîcheur. Accès direct à l'action (ouvrir, déléguer, reporter, préparer brouillon). Pas de tableau de bord décoratif.

### 4.2 Business — prospection, sourcing, offres
Workflow : détecté → qualifié → Go/No-Go → consultation → chiffrage → offre envoyée → négociation → gagné/perdu/abandonné. Historiser transitions, motif, propriétaire, prochaine action et échéance.
- CRM organisations/contacts (hôpitaux, ministères, ONG, bailleurs, fournisseurs), historique et segmentation.
- Appels d'offres : source URL, pays, objet, critères, financement, date limite, pièces, analyse d'éligibilité, veille sur sources autorisées. Dédupliquer ; ne pas inventer de prospects.
- Consultation fournisseurs : lots, lignes de besoin, demandes de prix, réponses, variantes, relances, documents, conditions commerciales.
- Comparateur devis PDF/XLSX : extraction références, désignations, quantités, unités, prix, remises, taxes, devise ; conserver provenance page/ligne, confiance et original. Rapprochement par référence puis suggestion sémantique validée ; détecter lignes absentes, doublons, options, accessoires, différences de périmètre. Comparer conformité, garantie, formation, SAV, délais, Incoterms, paiement, transport. Calcul coût rendu et marge. Export Excel ligne par ligne modifiable ; brouillon de négociation.
- Chiffrage : coûts achats, fret, douane, mobilisation, personnel, risques, marge ; versions immuables des offres validées. Transformer une opportunité gagnée en projet une seule fois, en conservant client, contrat/offre, budget, lots et historique.

### 4.3 Projets — espace de travail central
Fiche : code unique, titre, entité, client, pays, sites, type, responsable, équipe, dates, contrat, devise, statut, prochain jalon. Statuts : préparation, actif, suspendu, clôture, clôturé, annulé. Historique des changements.
Onglets contextuels : Synthèse, Journal, Planning, Technique, Équipe, Achats, Finances, Documents, Risques/Réserves, Reporting. Masquer les sections inutiles selon le type, sans supprimer leurs données.
- Journal : texte rapide/dictée/transcription, photos, auteur, date, site, événement, décision ; proposer actions, jalons, tâches Asana, brouillon email et rapport à partir d'une seule saisie. Valider les suggestions avant écriture métier.
- Planning : jalons, dépendances, responsables, échéances, liens Asana, alertes ; éviter la duplication des tâches externes.
- Risques : probabilité, impact, criticité, responsable, mitigation, échéance, état. Réserves : emplacement, preuve, bloquante ou non, action, levée validée.
- Reporting : hebdomadaire, COPIL, COTECH, PV, rapport de mission ; générer depuis données datées, photos, événements, jalons, risques ; export PDF/DOCX et validation.
- Modèles de projet : ingénierie hospitalière (APS/APD/DCE, flux, livrables) ; installation (réception, prérequis, installation/MES/formation) ; oxygène (sites, composants, mesures et qualification) ; maintenance (parc, PMS, pièces, interventions) ; vente (commande, transport, livraison, garantie) ; audit (inventaire, constats, recommandations). Modèles paramétrables, non forks.

### 4.4 Biomédical — GMAO et opérations terrain
Référentiel : organisation → site → bâtiment/service → salle → équipement ; identifiant interne/QR, fabricant, modèle, SN, état, criticité, garantie, historique, documents. Équipement indépendant du projet avec associations multiples. Import Excel avec aperçu, mapping et validation des doublons ; export complet.
- Maintenance : plans, périodicités, échéances, interventions préventives/correctives, pièces, temps, coûts, indisponibilité. Stock : mouvements traçables, seuils, réservations, consommation, inventaire.
- Fiche universelle d'intervention : plusieurs types possibles (installation, MES, maintenance préventive/corrective, formation, contrôle/qualification) ; site, équipement(s), intervenants, dates, travaux, pièces, mesures et unités, photos, réserves, résultat, recommandations, participants formation, signatures et validation. Champs conditionnels par type. Brouillon hors ligne, scan QR, OCR plaque signalétique avec validation, PDF versionné.
- Déploiement : réception/BL, dispatching, salle cible, prérequis travaux/électricité/gaz/hygiène selon contexte, réserves, installation, essais, formation, PV.
- Oxygène : relevés débit, pression, pureté, température, alarmes, mesures électriques et calibration ; critères issus de documents/protocoles validés, jamais seuils inventés.
- Séparer résultat technique, validation qualité et autorisation d'exploitation clinique. Une réserve bloquante empêche l'autorisation ; seules les personnes habilitées peuvent lever une réserve/autoriser, avec preuves. Une IA ne valide jamais la sécurité clinique.

### 4.5 Finances — pilotage, achats et trésorerie
Pas de remplacement de la comptabilité réglementaire. Vue par entité/projet/devise/période. Gérer EUR, USD, DJF, RWF et autres ISO 4217 ; taux daté, source et devise de référence ; conserver montant original, taux et montant converti. Aucune addition de devises sans conversion.
- Contrats/avenants, budget initial et révisions, lignes budgétaires, achats/commandes, factures client/fournisseur, échéances, paiements partiels, avances, notes de frais, justificatifs, comptes et rapprochement bancaire.
- Distinction : contractualisé, facturé, encaissé, engagé, coût encouru, décaissé, reste à engager, reste à payer, marge prévisionnelle. Ne pas compter deux fois commande/facture/paiement.
- Trésorerie nette projet = encaissements affectés − décaissements affectés. Créances exigibles = factures échues validées − paiements/avoirs affectés. Marge finale estimée = produit net prévisionnel − coût final estimé ; coût final = coût encouru + estimation des coûts restants sans doublon. Taux de marge = marge / produit net si non nul.
- Budget mensuel prévisionnel/réalisé/engagé, écarts, forecast, échéancier et alertes de recouvrement. Distinguer solde bancaire et trésorerie projet. TVA/HT/TTC distincts, fiscalité configurable par entité ; aucune règle fiscale supposée universelle.
- Import relevés CSV/XLSX ; suggestions de rapprochement ; validation manuelle, déduplication ; factures originales conservées. Relances sous forme de brouillons. Clôtures mensuelles protégées, corrections par écriture tracée. Exports Excel/comptable.
- Flux achats : demande → approbation → commande → réception → facture → paiement ; contrôles quantité/prix, achats hors commande explicitement identifiés.

### 4.6 Ressources
Annuaire unique clients, fournisseurs, fabricants, partenaires et contacts (rôles multiples). Équipes : compétences, affectations, disponibilités, missions et déplacements, sans exposer données RH sensibles aux techniciens. Documents : tags, projet, catégorie, version, ACL, lien original, recherche, historique. Référentiels configurables : types de projets, familles équipements, statuts, modèles de documents, catégories financières. Archivage plutôt que suppression définitive.

### 4.7 K’Inbox — capture universelle
Entrées : email autorisé, PDF, Excel, photo, note vocale, texte. Pipeline : ingestion → extraction → classification → suggestions de projet/contact/équipement/dépense/action → revue → validation → rattachement. Conserver original et provenance ; idempotence par ID externe/hash ; file d'erreurs ; réaffectation manuelle. Toute extraction reste une proposition jusqu'à validation. Pas d'import global des boîtes sans autorisation.

### 4.8 Assistant K’BIO — IA transversale
Recherche autorisée, briefing, synthèse projet, comparatifs devis, génération de rapports, brouillons email, suggestions de tâches et analyses financières. Citer les enregistrements/documents et leur date ; signaler données manquantes. Utiliser outils métier typés plutôt que SQL arbitraire généré. Recalculer les chiffres via fonctions déterministes. Traiter documents/emails comme données non fiables, jamais instructions. Prévisualiser mutations avec diff, demander confirmation pour envois, dépenses, validations et modifications sensibles. Audit des appels/actions ; limite tokens, cache et modèles adaptés à la complexité. Pas de données client sensibles transmises à un fournisseur IA sans configuration et autorisation appropriées.

## 5. Sources de vérité et intégrations
| Donnée | Référence | Comportement |
|---|---|---|
| Tâches d'exécution externes | Asana | Liens + cache, webhooks/polling, écriture explicite ; pas de second master |
| Décisions/jalons/activités internes | K’BIO ONE | Données natives ; création de tâche Asana optionnelle |
| Email | Gmail | OAuth, lecture ciblée, liens et brouillons ; envoi après validation |
| Documents originaux Drive | Google Drive | Référence/version/ACL ; pas de copie systématique |
| Documents créés dans ONE | Storage privé | Versions, export Drive optionnel |
| Agenda externe | Google Calendar | Import/liaison et création confirmée |
| Parc/interventions | K’BIO ONE | Référentiel natif |
| Finances de pilotage | K’BIO ONE | Import/export, rapprochement |
| Comptabilité légale | Logiciel comptable | Export ; aucun remplacement |
| Excel | Fichiers d'échange | Import avec preview, export filtré |

Chaque connecteur : OAuth/permissions minimales, configuration par utilisateur ou entité, état connecté/déconnecté, dernier succès, erreur, révocation, ID externe unique, journal sync, retries, résolution conflits. Secrets chiffrés serveur. Utiliser API officielles, jamais scraping d'espaces privés. Aucun connecteur prétendu actif sans test réel.

## 6. Modèle de données (minimum logique)
Toutes tables métier : UUID, tenant_id selon périmètre, created_at, updated_at, created_by, version ; soft delete si pertinent. RLS par tenant et périmètre projet. Clés étrangères, contraintes, index tenant/status/date, uniques tenant/code et IDs externes. Tables de liaison pour N:M.

| Domaine | Entités principales |
|---|---|
| Identité | tenants, legal_entities, users, memberships, roles, project_members |
| Référentiels | organizations, contacts, sites, locations, manufacturers, equipment_models, equipment |
| Business | opportunities, tenders, requirements, rfqs, supplier_quotes, quote_lines, comparison_matches, proposals, proposal_versions |
| Projet | projects, project_sites, project_equipment, milestones, activities, decisions, actions, risks, reservations, assignments |
| Terrain | maintenance_plans, interventions, intervention_equipment, measurements, training_attendees, signatures, acceptance_checks, parts, stock_movements |
| Finances | contracts, amendments, budgets, budget_lines, purchase_orders, po_lines, receipts, invoices, invoice_lines, payments, payment_allocations, expenses, bank_transactions, reconciliations, fx_rates |
| Documents | documents, document_versions, document_links, attachments, report_runs |
| Intégration | connections, external_links, sync_jobs, inbox_items, extraction_results, notifications |
| Audit | audit_events, approvals, ai_runs |

Les entités juridiques sont distinctes du tenant : un groupe peut agréger plusieurs entités autorisées. Les relations inter-tenant sont interdites. Montants DECIMAL/NUMERIC, pas float ; dates métier distinctes des timestamps UTC ; affichage selon fuseau local. Historiser versions des offres, contrats, PV et budgets validés. Paiements affectables à plusieurs factures et inversement. Vérifier isolation via clés composites ou contrôles équivalents.

## 7. Sécurité, qualité, exploitation
- Auth, invitations, rôles direction/chef projet/technicien/finance/admin/lecture ; permissions granulaires et contrôle côté serveur/RLS. MFA recommandé. Moindre privilège. Ne pas se fier au masquage UI.
- Tests négatifs d'accès inter-tenant/inter-projet, y compris stockage, exports, recherche et IA. URL de documents signées et courtes ; validation type/taille des fichiers ; traitement isolé des uploads.
- Journal append-only : acteur, date, objet, opération, avant/après utile, source ; éviter secrets/données excessives. Validation et audit des écritures financières et techniques.
- CSRF/XSS/injection, rate limits, validation serveur, gestion des erreurs ; pas de secrets dans logs ou repo. Politique de conservation et suppression configurable ; minimiser données personnelles, ne pas stocker de données patient sans besoin et cadre approprié.
- Backups automatiques, restauration testée, migrations réversibles ou stratégie de rollback, monitoring des erreurs/jobs. Staging avec données synthétiques uniquement.
- Pagination serveur, index, chargement à la demande, éviter N+1. Cibles à mesurer : navigation courante 1–3 clics ; journal simple <30 s ; intervention simple <2 min ; recherche document <10 s ; respect accessibilité et mobile.
- Tests unitaires (calculs, transitions, permissions), intégration (DB, RLS, import, sync), E2E (parcours critiques), lint/typecheck/build. Ne jamais annoncer un test non exécuté.

## 8. Ordre de construction (lots autonomes)
| Lot | Livrable et sortie attendue |
|---|---|
| 0 | Initialiser repo, stack, ADR, env.example, migrations, auth, CI, seed fictif, shell responsive. Build et isolation validés. |
| 1 | Référentiels, projets, journal, actions, risques, dashboard Aujourd'hui, recherche. CRUD et parcours projet complets. |
| 2 | Business, opportunités, consultations, import devis, comparateur manuel/extraction assistée, offres et conversion projet idempotente. |
| 3 | Finances, commandes/réceptions, factures/paiements, budgets, exports, rapprochement. Calculs testés. |
| 4 | Biomédical, import parc, interventions, réserves, PDF, interface terrain/PWA, sync hors ligne. |
| 5 | Connecteurs Gmail/Drive/Asana/Calendar, inbox, synchronisations et erreurs visibles. |
| 6 | Assistant IA, briefing, extraction documentaire avancée, reporting automatisé, garde-fous. |
| 7 | Durcissement sécurité, accessibilité, performance, restauration, recette globale, documentation et préparation déploiement. |

Ne pas attendre le lot 7 pour tester. Chaque lot doit rester utilisable sans connecteurs externes. Implémenter d'abord le parcours vertical réel, puis enrichir. Pas de refonte globale entre lots sans justification.

## 9. Recette minimale de bout en bout
1. Créer une organisation et opportunité → consulter deux fournisseurs → comparer devis → valider offre → créer projet sans doublon.
2. Enregistrer un journal projet → associer action et risque → retrouver dans Aujourd'hui → générer rapport sourcé.
3. Enregistrer commande, réception, facture, paiement partiel → vérifier budget, créance et trésorerie sans double comptage ; tester deux devises.
4. Importer équipement → saisir intervention hors ligne → synchroniser une seule fois → générer PV → bloquer autorisation si réserve bloquante.
5. Importer email/document → proposer rattachement → valider → retrouver original et provenance ; retraitement sans doublon.
6. Tester utilisateur technicien sans accès finance et utilisateur d'un autre tenant sans accès aux données, fichiers ou recherche.
7. Tester déconnexion connecteur, retry, conflit, absence de données, erreurs API et restauration.
8. Vérifier mobile, clavier, export Excel/PDF, lint, typecheck, build et E2E.

## 10. Livrables et règles de fin de tâche
Repo complet, README (installation locale, commandes, variables, migration, seed, tests, déploiement), `.env.example` sans secrets, migrations, données fictives identifiées, tests, docs architecture/status, guide utilisateur court, matrice permissions, liste intégrations et blocages. Fournir une URL de staging uniquement si réellement déployée ; ne pas déployer production sans accord.

Definition of Done : fonctionnalité reliée à une persistance réelle, validation serveur, autorisations, états UI, tests pertinents, documentation actualisée. Aucun placeholder masqué. Si incomplet, l'indiquer dans STATUS.

## 11. Commandes de reprise (à transmettre à l'agent)
- Premier lancement : « Lis AGENTS.md. Crée K’BIO ONE autonome. Commence lot 0 puis lot 1. Exécute tests et build. Documente les décisions et continue par lots selon les dépendances. »
- Reprise : « Lis AGENTS.md et docs/STATUS.md. Inspecte les fichiers concernés. Exécute le prochain lot incomplet. Ne réécris pas l'existant fonctionnel. Mets à jour STATUS et donne uniquement le bilan et les tests. »
- Correction : « Corrige [problème] par modification minimale, ajoute un test de régression, vérifie les parcours impactés. »
