# Matrice des droits

Deux barrières : la matrice applicative (`src/lib/auth/permissions.ts`, masque menus et actions) et la RLS PostgreSQL
(barrière finale : espace, entités juridiques autorisées, projets dont on est membre/responsable). Un rôle qui « voit » un
module ne voit donc que les lignes de son périmètre.

<!-- matrice:début (générée depuis CAPABILITIES ; test src/lib/auth/permissions-doc.test.ts) -->
| Capacité | admin | direction | chef_projet | technicien | finance | lecture |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| `settings.manage` | ✔ | — | — | — | — | — |
| `members.manage` | ✔ | — | — | — | — | — |
| `entities.manage` | ✔ | ✔ | — | — | — | — |
| `audit.view` | ✔ | ✔ | — | — | — | — |
| `business.view` | ✔ | ✔ | ✔ | — | — | ✔ |
| `business.edit` | ✔ | ✔ | ✔ | — | — | — |
| `projects.view` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `projects.create` | ✔ | ✔ | ✔ | — | — | — |
| `biomedical.view` | ✔ | ✔ | ✔ | ✔ | — | ✔ |
| `biomedical.edit` | ✔ | ✔ | ✔ | ✔ | — | — |
| `biomedical.validate` | ✔ | ✔ | ✔ | — | — | — |
| `field.use` | ✔ | ✔ | ✔ | ✔ | — | — |
| `finance.view` | ✔ | ✔ | — | — | ✔ | — |
| `finance.edit` | ✔ | — | — | — | ✔ | — |
| `finance.project` | ✔ | ✔ | ✔ | — | ✔ | — |
| `purchases.view` | ✔ | ✔ | ✔ | — | ✔ | ✔ |
| `purchases.edit` | ✔ | ✔ | ✔ | — | ✔ | — |
| `purchases.approve` | ✔ | ✔ | — | — | — | — |
| `purchases.send` | ✔ | ✔ | — | — | ✔ | — |
| `resources.view` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `resources.edit` | ✔ | ✔ | ✔ | — | — | — |
| `hr.view` | ✔ | ✔ | ✔ | — | ✔ | — |
| `hr.costs` | ✔ | ✔ | — | — | ✔ | — |
| `inbox.use` | ✔ | ✔ | ✔ | — | ✔ | — |
| `inbox.attach` | ✔ | ✔ | ✔ | — | — | — |
<!-- matrice:fin -->

## Règles complémentaires (RLS et métier)

- **Espace (tenant)** : aucune donnée d'un autre espace n'est lisible, même par un administrateur (testé : base et E2E).
- **Entités juridiques** : un membre peut être restreint à certaines entités ; projets, finances et pièces suivent.
- **Chef de projet** : finances, achats et validations biomédicales limités aux projets qu'il gère ou dont il est membre.
- **Commandes fournisseur** : toute commande, quel que soit son montant, est approuvée par la direction (`purchases.approve`, contrôlé aussi en base) ; l'envoi d'une commande approuvée est ouvert à la direction et à la finance (`purchases.send`).
- **Technicien** : interventions et terrain ; pas de finances (y compris via l'assistant IA, outil refusé).
- **Lecture** : consultation seule ; aucune action d'écriture n'est proposée ni acceptée.
- **RH** : salaires et coûts individuels (`hr_cost_rates`) réservés à admin, direction, finance ; le chef de projet voit les fiches (sans salaire), gère les affectations de ses projets et ne lit, pour ses projets, que la charge affectée en mois-ETP (`app.project_hr_costs` : montants, devise et affectations sans coût masqués hors admin, direction, finance — un montant agrégé permettait de déduire le salaire d'une personne seule affectée ; audit 2026-12-10). Pour ces rôles, l'engagé, l'encouru et la marge projet sont hors coûts RH, y compris dans le contexte IA. Indisponibilités (sans motif) : gérées par admin, direction, finance ; missions : rôles RH ou chef de projet pour ses projets. Technicien et lecture : aucun accès RH.
- **Fiche organisation 360°** (`/resources/organizations/[id]`, lot E 2026-12-10) : ouverte à tous les rôles qui voient les ressources ; chaque rubrique suit la capacité du rôle (opportunités, appels d'offres et devis : `business.view` ; projets et contrats : `projects.view` ; factures : `finance.view` ; commandes : `purchases.view` ; parc : `biomedical.view` ; intervenants : `hr.view`) puis la RLS. Modification et ajout de contact : `resources.edit`.
- **Journal d'audit** : append-only (aucune modification ni suppression possible, même par le propriétaire applicatif).
- **IA** : désactivée par défaut ; activation et autorisation d'envoi de données réservées à l'administrateur (`settings.manage`).
  Les outils de l'assistant s'exécutent sous la RLS de l'utilisateur ; une action n'est jamais créée sans confirmation humaine.
- **Messagerie** : chaque connexion IMAP/SMTP appartient à un utilisateur ; les mots de passe sont chiffrés et jamais relus par l'interface.
- **TVA récupérable** (`vat_recoveries`, vue `vat_items` : factures fournisseur et notes de frais) : lecture selon les droits finances du projet de la pièce (`app.fin_read`), mise à jour `finance.edit` (admin, finance). Aucun accès technicien ni lecture.
- **Justificatif de note de frais** (2026-12-11) : visible par qui voit la note (RLS de `expenses`, migration 0035) ; joindre ou remplacer : `finance.edit` (admin, finance), tant que la note n'est pas rejetée ni remboursée avec justificatif ; retrait seulement si la note est soumise. Technicien et autres espaces : aucun accès.
- **Prévisionnel** (`/finance?view=previsionnel`, 2026-12-11) : `finance.view` (admin, direction, finance), données sous RLS ; paie restant à verser et coûts RH prévisionnels : `hr.costs` uniquement. **Contrôle à trois voies** (fiche commande, tableau de bord Achats) : `finance.project` (lecture des factures) ; référence de ligne modifiable avec la ligne (`purchases.edit` / `finance.edit`). **Comparateur 4 dimensions** : lecture `business.view` ou `purchases.view`, saisie (dont douane) `business.edit`.
- **K'Inbox › issues** (2026-12-11) : élément visible et convertible par son propriétaire seulement ; prospect et devis fournisseur : `business.edit` ; facture et dépense : `finance.edit` ; action et rapport : `inbox.attach` (rôles ayant l'écriture projet en base ; plus proposé au rôle finance, toujours refusé par la base) + droit d'écriture sur le projet (contrôle en base). Depuis 2026-12-12 (0044) : **plusieurs traitements par élément**, un par type (`inbox_outcomes`, lecture : élément visible ; insertion : propriétaire de l'élément). La fiche créée suit ensuite la RLS de son module.
- **Paie** (`payroll_runs`, `payroll_payments`, `payroll_lines`, rattachement consultant `invoice_people`) : lecture admin, direction, finance (`hr.costs`) ; saisie, paiement et requalification d'une facture en paie : admin et finance. Aucun accès pour chef de projet, technicien, lecture.

## Comptes de base de données — 2026-12-11 (lot D)
| Rôle PostgreSQL | Connexion | Contourne la RLS | Usage |
|---|---|---|---|
| `kbio_owner` | oui (migrations seulement) | propriétaire | service `migrate` : schéma, amorçage, activation de `kbio_app` |
| `kbio_app` | oui (application) | non | ne lit rien sans `SET ROLE` ; peut devenir seulement `app_authenticated` ou `kbio_system` |
| `app_authenticated` | non | non | toute requête métier (`withUser`) |
| `kbio_system` | non | oui | tâches système (`withSystem` : session, connexion, santé, synchro, maintenance) ; aucun DDL, journal d'audit en ajout seul |

## Fichiers (import / export / dépôt) — 2026-12-08
- **Exporter** un type : capacité de lecture du module (`IO_KINDS[kind].view`, ex. `finance.view` pour factures et paiements, `projects.view` pour actions/risques) ; lignes limitées par la RLS. Route inconnue ou droit absent → 404.
- **Importer** : type marqué importable **et** capacité d'écriture du type (`RECORD_DEFS[kind].capability`) ; dans une fiche projet, droit d'écriture sur le projet. Chaque ligne repasse par `saveRecordAction` (mêmes contrôles qu'une saisie).
- **Déposer un document** : `inbox.use`.
- Jamais exportés/importés : RH (salaires, absences, coûts), paie, comptes bancaires.
- **Documents** (audit 2026-12-10) : relevés bancaires importés (`category = 'releve_bancaire'`) lisibles uniquement par admin, direction, finance et leur auteur.
- **Messagerie** (audit 2026-12-10) : le mot de passe enregistré n'est jamais réutilisé après changement de serveur, de port ou d'identifiant (à ressaisir) ; serveurs résolvant vers une adresse non publique refusés (hors serveur local de test).

## Modèles de projet par nature — 2026-12-11
- **Voir** parcours, indicateurs, données de nature, documents PDF : quiconque voit le projet (RLS `app.project_ok`). Indicateurs et blocs de document d'un module non visible par le rôle (biomédical, achats, contrats) masqués plutôt qu'affichés à zéro.
- **Saisir les données de nature, personnaliser le modèle** : gestionnaires du projet (`app.project_manage_ok` : admin, direction, chef de projet responsable) ; projet clôturé définitivement : lecture seule.
- **Créer les jalons manquants** : droit d'écriture sur le projet (`app.project_write_ok`).
- Un document non retenu par le modèle du projet renvoie 404.

## Cycle de vie équipement — 2026-12-11
- **Voir** : quiconque voit l'équipement.
- **Enregistrer une étape** : `biomedical.edit` et droit d'écriture sur le projet de rattachement s'il y en a un (contrôlé en base).
- **Autoriser l'exploitation** (y compris retour de maintenance) : décision humaine d'une personne habilitée — admin, direction, ou gestionnaire du projet de rattachement ; jamais automatique ; refusée tant qu'une réserve bloquante est ouverte sur l'équipement.
- Journal non modifiable et non supprimable.

## Business AO — 2026-12-11
- **Matrice de conformité, consultation multi-fournisseurs, relances** : lecture `biz_read` (admin, direction, chef de projet, lecture) ; écriture `business.edit` / `biz_write` (admin, direction, chef de projet). Technicien et finance : aucun accès (RLS).
- **Offre client et demande de prix (PDF / Word / Excel)** : quiconque voit l'opportunité ; l'offre client ne contient jamais de coût d'achat ni de note interne.
- **Devis → bon de commande** : `purchases.edit` (admin, direction, chef de projet, finance) et droit d'écriture achats sur le projet (RLS des commandes) ; devis validé seulement ; une commande non annulée par devis.

## Périmètre global — 2026-12-11
- Préférence d'affichage de chaque utilisateur (cookie du navigateur, propre à l'espace) : **ne donne ni ne retire aucun droit**. Les listes restent soumises à la RLS ; les choix proposés (entités, pays, projets) sont lus avec les droits de l'utilisateur, et un projet devenu invisible est ignoré.

## Achats → parc — 2026-12-12
- **Ajouter au parc** depuis une commande : `biomedical.edit` (admin, direction, chef de projet, technicien) et droit d'écriture biomédical sur le projet (RLS) ; la fiche commande elle-même reste réservée à `purchases.view`.
- **Origine sur la fiche équipement** : affichée seulement si la commande est visible pour l'utilisateur (RLS des achats) ; lien seulement avec `purchases.view`.

## Double authentification (MFA) — 2026-12-12
- **Constat de vérification** : la MFA prévue par l'ADR 0001 n'avait jamais été livrée ; seule l'authentification par mot de passe existait. Livrée par la migration 0046.
- TOTP (RFC 6238, 30 s, 6 chiffres, ±1 pas, rejeu refusé) ; secrets chiffrés AES-256-GCM (clé serveur) ; 10 codes de secours à usage unique (seuls leurs hachés sont conservés).
- Tables `user_mfa` et `mfa_challenges` : RLS sans policy et aucun droit pour `app_authenticated` (même un administrateur ne lit ni ne modifie un secret par l'application) ; accès par le chemin système « auth » uniquement.
- Connexion : mot de passe valide → défi à usage unique (5 min, 5 essais) → session créée seulement après le code. Les échecs de code comptent dans le verrouillage du compte (5 échecs / 15 min).
- Activation par chacun (menu utilisateur › Sécurité du compte) ; à l'activation, les autres sessions du compte sont fermées. Désactivation et nouveaux codes : code valide exigé.
- Obligation par rôle : `MFA_REQUIRED_ROLES` ; un rôle concerné sans MFA est dirigé vers l'activation, aucune page ni action métier accessible avant (garde dans `requireUser`) ; désactivation alors refusée.
- Administrateur (`members.manage`) : statut MFA des membres visible (actif/inactif, jamais le secret) ; réinitialisation d'un membre (appareil perdu) qui ferme ses sessions ; pas sur son propre compte. **Audit 2026-12-12** : le second facteur étant global au compte, la réinitialisation exige que l'administrateur soit administrateur actif de **tous** les espaces du membre (sinon refus) ; la désactivation par l'utilisateur est refusée si **l'un** de ses rôles actifs, dans n'importe quel espace, impose la MFA.
- **Invitation acceptée par un compte existant (audit 2026-12-12)** : mêmes garde-fous qu'une connexion — échecs journalisés, verrouillage après 5 échecs / 15 min, et, si le compte a la MFA, défi à usage unique : l'adhésion à l'espace et la session ne sont créées qu'après le code. Le lien d'invitation (visible par l'administrateur qui invite) ne révèle plus si un compte existe pour l'adresse : formulaire unique. Vérification de mot de passe à coût constant pour un compte inconnu (pas d'énumération par le temps). Adresse IP de journalisation : `X-Real-IP` posé par le nginx hôte (l'en-tête `X-Forwarded-For` fourni par le client n'est plus cru).

## Droits des modules récents — vérification 2026-12-12
Revue des capacités et de la RLS des ajouts du cycle : comparatif ↔ matrice (`business.edit` + RLS opportunité), parc depuis commande (`biomedical.edit`, origine visible seulement avec `purchases.view` et commande visible en RLS), Inbox multi-traitements (`inbox_outcomes` : lecture si élément visible, insertion par son propriétaire ; `inbox.attach` pour action/rapport), axes équipement (autorisation : habilitation inchangée + disponibilité technique), MFA (ci-dessus). Écart corrigé : action/rapport Inbox proposés au rôle finance alors que refusés par la base.

