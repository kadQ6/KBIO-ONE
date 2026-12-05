# Guide utilisateur — K'BIO ONE

## Démarrer
- Connexion par email + mot de passe (lien d'invitation envoyé par un administrateur). Langue FR/EN et thème dans le menu utilisateur.
- **Aujourd'hui** : vos actions prioritaires (avec le motif), projets à surveiller, jalons et échéances commerciales à 14 jours, réserves bloquantes, risques critiques, créances échues, commandes à approuver, maintenances en retard, éléments de l'Inbox.
- Recherche globale (⌘K / Ctrl+K) et bouton « + Nouveau » disponibles partout.
- **Favoris** : étoile sur une fiche projet, opportunité ou équipement → section « Mes favoris » d'Aujourd'hui.
- **Vues enregistrées** : sur une liste filtrée, « Enregistrer la vue » ; la vue se rappelle d'un clic et reste personnelle.

## Projets
- Liste filtrable ; fiche à onglets : Synthèse, Journal (réunions, décisions, appels ; « Créer une action » / « Créer un risque » depuis une entrée), Planning, Actions, Risques & réserves, Équipe, Achats, Finances, Technique, Documents, Reporting.
- Une réserve bloquante ne se lève qu'avec une preuve. Les statuts suivent des transitions contrôlées.
- Reporting : rapport généré sans IA, chaque élément renvoie à sa source ; « Valider » fige le rapport ; impression/PDF par le navigateur.

## Business
- Pipeline d'opportunités → besoins → consultation fournisseurs → import des devis (Excel/CSV, en 2 étapes) → comparatif → offre versionnée → validée → gagnée → projet créé une seule fois.

## Finances
- Contrats, budget (depuis l'offre), commandes (approbation direction/finance), réceptions, factures, paiements (partiels, avoirs), notes de frais, banque (import de relevés, rapprochement), clôtures mensuelles, export comptable. Chaque montant garde sa devise d'origine et son taux.

## Biomédical et terrain
- Parc (import, QR), plans de maintenance, interventions (mesures avec critère sourcé, réserves, signatures, PV PDF).
- Trois décisions distinctes : résultat technique, validation qualité, autorisation d'exploitation clinique (humaine, jamais automatique).
- **Terrain** (`/field`) : fonctionne hors ligne ; synchronisez explicitement au retour du réseau (aucun doublon).

## K'Inbox et messagerie
- Importez fichiers et emails, ou connectez votre boîte (IMAP/SMTP). Les suggestions de rattachement ne sont jamais appliquées sans votre validation.
- Les réponses sont préparées en brouillon et envoyées seulement après confirmation.

## Assistant IA (si activé par l'administrateur)
- Questions sur vos projets, briefing du jour, synthèse de rapport, extraction de documents. Les réponses citent leurs sources [S1]… ; toute action proposée doit être confirmée. L'IA ne valide jamais la sécurité clinique.

## Administration
- Paramètres : entités juridiques, membres et rôles (voir `docs/PERMISSIONS.md`), journal d'audit, Assistant IA (autorisation, activation, plafond, consommation).
