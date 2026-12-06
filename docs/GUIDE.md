# Guide utilisateur — K'BIO ONE

## Démarrer
- Connexion par email + mot de passe (lien d'invitation envoyé par un administrateur). Langue FR/EN et thème dans le menu utilisateur.
- **Menu** : dix pages — Aujourd'hui, Business, Projets, Biomédical, Achats, Finances, Terrain, Ressources, Inbox, Assistant (Paramètres à part).
- **Aujourd'hui** : briefing du jour, **décisions attendues** (commandes, Go/No-Go, interventions à valider, autorisations suspendues), **alertes** (réserves bloquantes, risques critiques, jalons dépassés, créances échues, TVA en retard, échéances commerciales, maintenances en retard, Inbox), vos actions prioritaires et le portefeuille.
- Recherche globale (⌘K / Ctrl+K) et bouton « + Nouveau » disponibles partout.
- **Favoris** : étoile sur une fiche projet, opportunité ou équipement → section « Mes favoris » d'Aujourd'hui.
- **Vues enregistrées** : sur une liste filtrée, « Enregistrer la vue » ; la vue se rappelle d'un clic et reste personnelle.

## Projets
- Onglets : Portefeuille, Planning (frise), Journal de bord, Actions et Risques (tous projets visibles).
- Liste filtrable ; fiche à onglets : Synthèse, Journal (réunions, décisions, appels ; « Créer une action » / « Créer un risque » depuis une entrée), Planning, Actions, Risques & réserves, Équipe, Achats, Finances, Technique, Documents, Reporting.
- Une réserve bloquante ne se lève qu'avec une preuve. Les statuts suivent des transitions contrôlées.
- Reporting : rapport généré sans IA, chaque élément renvoie à sa source ; « Valider » fige le rapport ; impression/PDF par le navigateur.

## Business
- Onglets : Pipeline (Kanban par défaut, glisser-déposer), Prospects & appels d'offres, Consultations (toutes les demandes de prix), Offres (dernière version, marge).
- Pipeline d'opportunités → besoins → consultation fournisseurs → import des devis (Excel/CSV, en 2 étapes) → comparatif → offre versionnée → validée → gagnée → projet créé une seule fois.

## Achats
- **Comparateur de devis** : une colonne par fournisseur ; acquisition (calculée depuis les lignes ou saisie), transport et options retenues se modifient directement ; total rendu, contre-valeur et écart au moins-disant se recalculent à la frappe.
- **Commandes** : toutes les lignes de commande dans un tableau type Excel (édition au clavier, collage depuis Excel, export) ; **Fournisseurs** ; **Taux de change** (seul endroit où les taux sont saisis).

## Finances
- Trois rubriques jamais mélangées : **Trésorerie** (encaissements, paiements, banque), **Facturation** (créances, fournisseurs à payer, TVA, clôtures), **Rentabilité** (contrats, engagements, marge par projet).
- Contrats, budget (depuis l'offre), commandes (approbation direction/finance), réceptions, factures, paiements (partiels, avoirs), notes de frais, banque (import de relevés, rapprochement), clôtures mensuelles, export comptable. Chaque montant garde sa devise d'origine et son taux.

## Biomédical et terrain
- Rubriques : Inventaire (parc, bases GMAO, stock), Interventions (réalisées, préventif), Qualification (mises en service, contrôles, autorisations).
- Parc (import, QR), plans de maintenance, interventions (mesures avec critère sourcé, réserves, signatures, PV PDF).
- Trois décisions distinctes : résultat technique, validation qualité, autorisation d'exploitation clinique (humaine, jamais automatique).
- **Terrain** (`/field`) : fonctionne hors ligne ; synchronisez explicitement au retour du réseau (aucun doublon).

## Ressources
- Annuaire (organisations, contacts, sites), Équipes (RH), Documents (pièces reçues, PV, liens Drive/Asana de tous les projets).

## K'Inbox et messagerie
- Importez fichiers et emails, ou connectez votre boîte (IMAP/SMTP). Les suggestions de rattachement ne sont jamais appliquées sans votre validation.
- Les réponses sont préparées en brouillon et envoyées seulement après confirmation.

## Assistant IA (si activé par l'administrateur)
- Questions sur vos projets, briefing du jour, synthèse de rapport, extraction de documents. Les réponses citent leurs sources [S1]… ; toute action proposée doit être confirmée. L'IA ne valide jamais la sécurité clinique.

## Administration
- Paramètres : entités juridiques, membres et rôles (voir `docs/PERMISSIONS.md`), journal d'audit, Assistant IA (autorisation, activation, plafond, consommation).
