# Recettes métier — qualification des parcours (préparées le 2026-12-12)

Quatre cas types fournis par K'BIO, à dérouler **par les utilisateurs métier**, de préférence en préproduction
(`deploy/preprod-vps.sh`, données fictives ou copie assainie). Ce document ne contient aucune donnée client : chaque recette
se joue avec un dossier réel choisi par le métier, ou avec des données [FICTIF].

Pour chaque étape : résultat attendu, contrôle chiffré à faire à la main, test automatisé qui couvre déjà l'étape (s'il existe).
Une étape est **validée** quand le résultat est obtenu sans ressaisie ni contournement ; sinon, noter l'écart (colonne « Constat »).

Légende couverture : ✔ couvert par un test automatisé · ◐ en partie · ✘ non couvert (à observer en recette).

---

## R1 — Installation hospitalière (Guadeloupe) — nature « Installation et mise en service »
Projet en EUR, entité française, site hospitalier, phases Réception → Dispatching → MES → Formation → PV.

| # | Étape | Résultat attendu | Contrôle | Couverture | Constat |
|---|---|---|---|---|---|
| 1 | Créer le projet (nature Installation) | Phases, jalons et champs de la nature créés | 5 phases, champs « équipements prévus », « site de livraison », « MES cible » | ✔ `project-nature.spec` | |
| 2 | Commande fournisseur → approbation → réception | Commande approuvée par la direction, réception partielle puis totale | Quantités reçues = quantités livrées sur le bordereau | ✔ `lot3`, `three-way` | |
| 3 | « Ajouter au parc » depuis la commande | Un équipement par unité reçue, sans ressaisie ; refus au-delà des unités reçues | Σ valeurs d'acquisition = unités reçues × PU × taux | ✔ `journey-purchase-fleet-finance` | |
| 4 | Affectation au site, prérequis validés | Étapes du cycle de vie ; site obligatoire, commentaire obligatoire | Journal du cycle de vie daté et signé | ✔ `equipment-lifecycle` | |
| 5 | Installation, MES, formation | Chaque étape exige une intervention validée du bon type | Intervention de MES liée à l'équipement | ✔ `equipment-lifecycle`, `lot4` | |
| 6 | Autorisation d'exploitation | Refusée si réserve bloquante ou équipement en panne ; décision d'une personne habilitée | Fiche : déploiement « Terminé », autorisation « Autorisé », « Utilisable en clinique : Oui » | ✔ `equipment-lifecycle` (0045) | |
| 7 | PV de réception | Document généré avec équipements, réserves, signatures | Nombre d'équipements du PV = parc du projet | ◐ `project-nature` (documents) | |
| 8 | Facture fournisseur → paiement | Contrôle à trois voies sans écart ; marge du projet mise à jour | Coût projet = facture HT ; aucune double comptabilisation | ✔ `lot3`, `three-way` | |
| 9 | Périmètre « Guadeloupe / entité FR » | Listes et tableaux de bord limités ; mention « appliqué sur cette page » | Totaux du tableau de bord = somme des lignes filtrées | ◐ `scope.spec` | |

## R2 — Centrales PSA (Rwanda) — nature « Pré-installation / oxygène »
Projet en devise locale ou USD, prérequis techniques (local, alimentation électrique, fluides), mesures et qualification.

| # | Étape | Résultat attendu | Contrôle | Couverture | Constat |
|---|---|---|---|---|---|
| 1 | Opportunité AO → matrice de conformité | Exigences importées sans ressaisie ; éliminatoires suivies | Envoi refusé tant qu'une éliminatoire est « à vérifier », « partiel » ou « non conforme » | ✔ `business-tender`, `tender-compliance` (base) | |
| 2 | Consultation fournisseurs → comparatif | Moins-disant calculé, conformité des devis | Offre retenue visible dans la matrice ; badge « Incohérent » si conforme déclaré sur offre partielle | ✔ `comparator`, `business-tender` | |
| 3 | Offre client (prix, marge, aléas) | Totaux identiques à l'écran, en Excel, PDF et Word | Recalcul à la main : Σ (PU arrondi × qté) + prestations | ✔ `client-offer` (unitaire) | |
| 4 | Gagnée → projet → bon de commande depuis le devis validé | Projet unique ; commande en devise du devis, lignes nettes de remise, une seule fois | Montant commande = devis validé | ✔ `business-tender`, `lot2` | |
| 5 | Prérequis (fiche prérequis, mesures) | Champs de la nature : local, alimentation, fluides ; mesures enregistrées | Fiche prérequis générée avec signatures | ◐ `project-nature` | |
| 6 | Change USD / devise locale | Taux à la date ; refus si taux manquant | Contre-valeur dans la devise du projet | ✔ `lot3`, `data-io` (taux) | |
| 7 | Qualification et mise en service des centrales | Interventions validées, checklist, ECME étalonné | Intervention refusée si ECME hors validité | ✔ `gmao` (référentiels) | |

## R3 — Architecture hospitalière (RDC) — nature « Ingénierie »
Phases APS → APD → DCE → Flux → Livrables ; projet à dominante études (temps passé, livrables), peu d'équipements.

| # | Étape | Résultat attendu | Contrôle | Couverture | Constat |
|---|---|---|---|---|---|
| 1 | Créer le projet (nature Ingénierie) | Phases et champs (MOA, surface, lits, services) | 5 phases | ◐ `project-nature` (autre nature) | |
| 2 | Équipe, affectations, coûts RH | Coûts salariaux visibles seulement admin / direction / finance | Le chef de projet ne voit pas les salaires | ✔ `hr` (base) | |
| 3 | Jalons et livrables, note d'avancement | Avancement par phase ; note générée | Note = phases + indicateurs + actions + risques | ◐ | |
| 4 | Facturation par jalon, encaissements | Créances par échéance ; « sans échéance » séparées | Ancienneté des créances cohérente avec les factures | ✔ `forecast` | |
| 5 | Inbox : un e-mail → facture **et** action | Deux traitements sur le même message, sans doublon | Liste « Traitements effectués » sur l'élément | ✔ `inbox-outcomes` (facture + dépense) | |
| 6 | Planning multi-projets | Projet visible dans la frise ; périmètre pays RDC | Frise limitée à 200 projets actifs (au-delà : message explicite) | ◐ `interfaces` | |

## R4 — Fourniture biomédicale (Djibouti) — nature « Fourniture »
Phases Consultation → Achat → Transport → Livraison ; Incoterm, lieu de livraison, date prévue.

| # | Étape | Résultat attendu | Contrôle | Couverture | Constat |
|---|---|---|---|---|---|
| 1 | Opportunité → devis fournisseurs → offre validée | Comparatif, prix de vente, marge | Prix validé = offre client | ✔ `lot2`, `business-tender` | |
| 2 | Bon de commande depuis le devis validé | Commande « demande » sur le projet, une seule fois | Second clic : lien vers la commande existante | ✔ `business-tender` | |
| 3 | Approbation, envoi, réceptions partielles | Rôles : approbation direction, envoi finance | Restant à recevoir exact | ✔ `lot3` | |
| 4 | Bordereau de livraison | Document avec commandes, équipements, signatures | Quantités livrées = réceptions | ◐ | |
| 5 | Mise au parc client (si maintenance ensuite) | « Ajouter au parc » sans ressaisie ; origine commande visible | Valeur d'acquisition en devise du projet | ✔ `journey-purchase-fleet-finance` | |
| 6 | Import / export d'un gros inventaire | 5 000 à 20 000 lignes ; doublons reconnus ; export complet ou signalé partiel | Ré-import : 0 créé, tout en doublon | ✔ `inventory-volume` | |
| 7 | Facture client, encaissement, marge | Marge réalisée = vente − achats − frais | Recalcul à la main | ◐ `lot3` | |

---

## Écarts de couverture à observer en priorité
- Documents générés (PV de réception, fiche prérequis, bordereau de livraison) : contenu vérifié en partie seulement.
- Nature « Ingénierie » : aucun parcours automatisé dédié.
- Marge réalisée d'un projet de fourniture de bout en bout : contrôlée par morceaux.

## Procès-verbal de recette
| Recette | Date | Personnes | Étapes validées / total | Écarts bloquants | Décision |
|---|---|---|---|---|---|
| R1 Guadeloupe | | | / 9 | | |
| R2 Rwanda | | | / 7 | | |
| R3 RDC | | | / 6 | | |
| R4 Djibouti | | | / 7 | | |
