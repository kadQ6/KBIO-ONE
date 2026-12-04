# STATUS — K'BIO ONE

_Dernière mise à jour : 2026-12-05_

## État des lots
| Lot | État | Notes |
|---|---|---|
| 0 Fondations | ✅ terminé | Stack, migrations, RLS, auth, shell, CI, seed, tests |
| 1 Référentiels / projets / Aujourd'hui | ✅ terminé | Voir détail ci-dessous ; restes listés |
| 2 Business | ✅ terminé | Voir détail ci-dessous ; restes listés |
| 3 Finances | ⏳ prochain | |
| 4–7 | ⬜ non commencé | Écrans « module prévu au lot N » sans données fictives |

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
- Migration `0003_business` (réversible) : opportunities (code `OPP-AAAA-NNN`, workflow détecté → qualifié → Go/No-Go → consultation → chiffrage → offre envoyée → négociation → gagné/perdu/abandonné, transitions et motifs contrôlés en base, historique), tenders (dédoublonnage URL/référence, date-heure limite locale), documents (originaux, SHA-256), rfqs (consultation par lot), requirements, rfq_suppliers (suivi envoi/relance/réponse), supplier_quotes (taux daté/sourcé, Incoterm, paiement, délai, garantie, formation, SAV, fret, droits, conformité, variantes), quote_lines (provenance ligne, confiance), comparison_matches (proposé/validé/rejeté, horodaté), proposal_versions + proposal_lines (validation direction, totaux SQL, immuables), `app.convert_opportunity` (idempotente, atomique). RLS par entité (ADR 0004).
- Écrans : Business (pipeline par étape avec montants par devise, filtres persistants, « mes opportunités »), fiche opportunité à onglets : Synthèse (historique, motif, Go/No-Go), Appel d'offres, Consultations (besoins, fournisseurs consultés, devis + lignes éditables, import), Comparatif (matrice ligne par ligne convertie, mieux-disant, manques, écarts de quantité, doublons, hors périmètre/options, coût rendu, conditions commerciales, rapprochement assisté/manuel, export Excel modifiable, brouillons de négociation), Chiffrage & offre (versions, reprise d'un devis sans double saisie, marge, validation, envoi), conversion en projet.
- Import de devis XLSX/CSV avec aperçu, correspondance de colonnes modifiable, lignes excluables ; original téléchargeable ; réimport idempotent.
- Intégrations lot 1 : « + Nouveau », recherche globale (opportunités, appels d'offres), Aujourd'hui (prochaines actions ≤ 7 j, opportunités sans prochaine action, dates limites AO ≤ 14 j), lien projet ↔ opportunité d'origine.
- Seed : opportunité fictive DJF avec AO, consultation, 2 fournisseurs, 1 devis EUR (taux fictif).

## Tests exécutés (2026-12-05, lot 2)
- `npm test` : 93/93 ✅ (unit 52 dont workflow, calculs décimaux devis/offre, rapprochement, comparatif, brouillon de négociation, parsing nombres FR/EN, CSV/XLSX ; db 41 dont 15 Business : périmètre entité/rôle/tenant, workflow et motifs, dédoublonnage AO, cohérence des clés composites, unicité des rapprochements, immutabilité des offres validées, conversion parallèle sans doublon).
- `npm run test:e2e` : 7/7 ✅ — parcours complet opportunité → Go/No-Go motivé → consultation → import XLSX (aperçu, provenance, réimport sans doublon) → rapprochements proposés puis validés → export Excel vérifié → chiffrage repris du devis (totaux 29 000 / 34 800 €) → validation direction → envoi → gagnée → projet créé une seule fois ; accès technicien/autre tenant refusés ; Aujourd'hui.
- lint ✅ · typecheck ✅ · build ✅ · contrôle visuel desktop/mobile (pas de débordement).

## Restes connus lot 2 (non bloquants)
- Extraction des devis **PDF** : original conservé, lignes à saisir (ou import XLSX/CSV) — extraction assistée au lot 6 (IA).
- Envoi des demandes de prix et des brouillons de négociation : texte prêt à copier ; envoi via connecteur mail au lot 5 (cf. décision Gmail/Hostinger).
- Veille automatique d'appels d'offres sur sources autorisées : lot 5/6 (saisie manuelle et dédoublonnage disponibles).
- Export PDF/DOCX de l'offre : avec le moteur de rapports (lot 6) ; budget du projet issu de l'offre : lot 3 (finances).
- Taux de change saisis par devis (date + source) ; référentiel `fx_rates` partagé au lot 3.
- Stockage local des originaux (`STORAGE_DIR`) : prévoir un stockage objet privé et des URL signées courtes au déploiement.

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
- Vercel / base PostgreSQL de staging : accès non fournis. Stockage objet privé pour les originaux : non fourni.

- Validation des offres réservée à admin/direction (arbitrage) ; chefs de projet préparent les versions.
- Une opportunité = une offre versionnée (pas de table `proposals` séparée) — ADR 0004, réversible.
- Sous-domaine `one.kbio-conseil.com` créé dans la zone DNS Hostinger (A → 187.124.216.88, même serveur que les autres outils) : la cible d'hébergement de l'application reste à décider (Vercel prévu par la spec ; serveur Hostinger possible).

## Prochaine tâche
Lot 3 : Finances — contrats/avenants, budgets (initial issu de l'offre validée) et révisions, commandes/réceptions, factures client/fournisseur, paiements partiels et affectations multiples, référentiel de taux `fx_rates`, trésorerie projet, créances, marge prévisionnelle, exports, import relevés et rapprochement.
