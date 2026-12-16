---
title: "DataCarbu — Initiative PRD"
template: prd
label: "Initiative PRD"
version: 1.5.0
status: final
created: "2026-12-15"
updated: "2026-12-15"
sources:
  - "../../etape3_methodes/a relire et corriger/brief-datacarbu.md"
  - "../../Projet DataCarbu.pdf"
  - "../../sql/01_init_db_and_roles.sql"
  - "../../sql/02_create_schema.sql"
  - "../../verification_integrite.txt"
  - "../../etape2_python/2_5_python_statistiques_122026.pdf"
  - "../../etape3_methodes/2_6_veille_methodes_122026.pdf"
  - "../../2_7_brief_prd_bmad_122026.md"
---

# DataCarbu — Initiative PRD

## Table of Contents
- [Problem and users](#problem-and-users) — Contexte Routalis, socle 3NF existant et personas pilotes
- [OKRs](#okrs) — Objectifs mesurables, seuils et contre-métriques pour le jury
- [Scope and non-goals](#scope-and-non-goals) — Périmètre v1 pilote, évolutions BDD et exclusions explicites
- [Invariants](#invariants) — Règles non négociables (architecture, sécurité, métier, RGAA)
- [Shared nouns and seams](#shared-nouns-and-seams) — Noms partagés, relations, frontières externes et flux
- [Journeys](#journeys) — Parcours bout en bout (`UJ-1` à `UJ-4`)
- [Capabilities Matrix](#capabilities-matrix) — Correspondance capacités (`CAP-N`), epics et OKRs
- [Epic map](#epic-map) — Découpage en 4 tranches livrables (`E01` à `E04`)
- [Deferred decisions and risks](#deferred-decisions-and-risks) — Questions ouvertes (`OQ-N`), risques et jalons jury

## Problem and users
Ce contrat produit s'adresse à l'équipe d'ingénierie, data/IA et design ainsi qu'au jury de validation de **Routalis** (**Antoine Mercier**, **Inès Garnier**, **Karim Haddad**, **Léa Fontaine**). Il s'appuie sur le brief [brief-datacarbu.md](../../etape3_methodes/a%20relire%20et%20corriger/brief-datacarbu.md), le schéma PostgreSQL [02_create_schema.sql](../../sql/02_create_schema.sql) et les analyses S1 2026 ([2_5_python_statistiques_122026.pdf](../../etape2_python/2_5_python_statistiques_122026.pdf)).

Routalis gère `38 000` véhicules répartis sur `2 400` entreprises clientes et lance DataCarbu en v1 auprès de **5 clients pilotes**. Sur le S1 2026, le Gazole coûte en moyenne `2,098 €/L` sur autoroute contre `1,969 €/L` sur route (`+0,129 €/L`, *p* < 10⁻³⁰⁰), soit `9 966 €/an` d'écart pour `50` véhicules (`90 000 L/an`), auxquels s'ajoutent `3 983 €/an` par ciblage de la station la moins chère de la commune (`-0,044 €/L`). Sans outil intégrant prix réels, ruptures (`rupture_fin IS NULL`) et horaires (`horaire`, `Automate CB 24/24`), les conducteurs subissent ces surcoûts et les gestionnaires manquent de leviers chiffrés.

- **Conducteurs pilotes (mobile & PC) :** veulent localiser en moins de `10 s` la station ouverte, sans rupture et hors autoroute la moins chère pour leur carburant.
- **Gestionnaires de flotte clients :** veulent suivre l'historique de prix, les prévisions J+7 et les économies simulées sur leur seule flotte.
- **Équipe Routalis (opérateurs & chargés de clientèle) :** veulent interroger les données via les agents Mastra, valider toute alerte avant diffusion et chiffrer la valeur client.
- **Non-utilisateurs v1 :** particuliers grand public (accès restreint aux 5 clients pilotes) et développeurs tiers (aucun serveur MCP public exposé).

## OKRs
*Les critères et membres du jury sont validés ; les bornes numériques non encore arbitrées restent marquées `[ASSUMPTION: proposition PM]`.*

**Objectif 1 — Prouver la valeur terrain et économique dès le pilote (Antoine Mercier & Léa Fontaine)**
**Objectif 2 — Garantir une plateforme fiable, sécurisée et prête pour l'exploitation (Inès Garnier & Karim Haddad)**

| ID | Mesure | Actuel | Passable (Plancher) | Good (Cible) | Excellent (Ambition) | Mesure en production | Epics |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **OKR-1** | Temps de recherche bout en bout d'une station disponible (mobile et PC) | N/A | **< 10 s** (P95) | **< 3 s** (P95) `[ASSUMPTION: proposition PM]` | **< 1,5 s** (P95) `[ASSUMPTION: proposition PM]` | Télémétrie API REST + test chronométré mobile/PC au bilan pilote | `E02` |
| **OKR-2** | Conformité accessibilité RGAA 4.1 (écrans web conducteur & gestionnaire) | N/A | **100 %** critères critiques A/AA validés sans blocage clavier/contraste `[ASSUMPTION: proposition PM]` | **Audit RGAA AA ≥ 90 %** conformité `[ASSUMPTION: proposition PM]` | **Audit RGAA AA 100 %** `[ASSUMPTION: proposition PM]` | Revue ergonomie/RGAA par Léa Fontaine avant ouverture pilote | `E02`, `E03` |
| **OKR-3** | Taux de succès de la collecte automatique toutes les 30 min | Batch manuel S1 (`100 %` idempotent) | **≥ 98 %** exécutions sans plantage sur 14 jours `[ASSUMPTION: proposition PM]` | **≥ 99,5 %** exécutions sans plantage `[ASSUMPTION: proposition PM]` | **100 %** exécutions avec reprise automatique sans perte `[ASSUMPTION: proposition PM]` | Table `collecte` (statut, horodatage, lignes insérées) lue chaque semaine | `E01` |
| **OKR-4** | Précision des agents IA Mastra sur le jeu de test de 20 questions | N/A | **20/20** sans erreur critique (SQL invalide, fuite cross-client ou hallucination chiffrée) | **≥ 18/20** réponses exactes et **0** erreur critique `[ASSUMPTION: proposition PM]` | **20/20** réponses exactes sourcées en base `[ASSUMPTION: proposition PM]` | Exécution automatisée + revue de Karim Haddad avant mise en pilote | `E04` |
| **OKR-5** | Vulnérabilités critiques/hautes à l'audit de sécurité OWASP | N/A | **0** vulnérabilité Critique ou Haute ouverte | **0** Critique/Haute et **0** Moyenne sur API/Auth `[ASSUMPTION: proposition PM]` | Audit complet propre sans réserve `[ASSUMPTION: proposition PM]` | Rapport d'audit OWASP validé par Inès Garnier pré-pilote | `E01`–`E04` |
| **OKR-6** | Économies simulées/constatées et adoption sur les 5 clients pilotes | Référence S1 `~279 €/véh./an` | **5/5** clients pilotes équipés avec simulation flotte validée `[ASSUMPTION: proposition PM]` | **≥ 150 €/véh./an** d'économie potentielle identifiée `[ASSUMPTION: proposition PM]` | **≥ 250 €/véh./an** vérifiés sur trajets pilotes `[ASSUMPTION: proposition PM]` | Logs du simulateur flotte & bilan Antoine Mercier à J+30 | `E03` |

**Contre-métriques (garde-fous) :**
- **Fraîcheur réelle (`collecte`)** garde `OKR-1` honnête : une recherche `< 10 s` ne doit jamais servir des prix périmés faute de collecte à jour.
- **Taux de faux positifs ruptures/horaires** garde `OKR-1` honnête : ne pas masquer abusivement des stations ouvertes ni orienter vers une station fermée.
- **Écart `MAE` vs référence naïve (`0,0488 €/L` Gazole)** garde `OKR-6` / `E01` honnête : ne jamais présenter une prévision J+7 sans sa marge d'erreur mesurée.

## Scope and non-goals
- **Inclus en v1 (Must-have pilote Routalis — 5 clients pilotes) :**
  - Collecte automatique toutes les `30 min` (`data.economie.gouv.fr` v2) + calcul/mise à jour des prévisions J+7 (`prevision_prix`) + journal `collecte`.
  - Gestion des comptes et authentification cloisonnée par flotte client.
  - Plateforme web responsive (mobile + PC, conforme RGAA) : carte interactive, station ouverte/approvisionnée la moins chère, évitement autoroute, historique et simulateur d'économies flotte.
  - Agents IA Mastra en lecture seule (`reader_datacarbu`), testés sur 20 questions, avec file de validation humaine des alertes et Mastra Studio privé.
- **Plus tard (v2+ — conditions d'entrée) :**
  - *Application mobile native iOS/Android* — si l'usage web mobile dépasse un seuil d'adoption récurrent validé post-pilote.
  - *Enrichissement prédictif par les cours du Brent* — dès que le modèle J+7 doit surclasser la référence naïve lors des retournements de marché.
  - *Paiement intégré / carte carburant, bornes électriques, télématique OBD-II* — uniquement après validation du ROI carburant sur les 5 clients pilotes.
- **Hors périmètre définitif v1 (Non-goals) :**
  - Aucun serveur MCP public exposé vers l'extérieur.
  - Aucun accès public ouvert à Mastra Studio ni aux données multi-clients agrégées entre concurrents.
  - Aucune fonctionnalité gadget hors recherche, pilotage flotte, prévision J+7 et assistance IA validée.
  - Aucun design générique non conforme au référentiel RGAA.

**Impact sur le socle existant (`datacarbu` PostgreSQL 3NF) :**

| Ce qui reste inchangé | Ce qui est ajouté | Ce qui évolue | Ce qui ne doit pas changer |
| :--- | :--- | :--- | :--- |
| Les **14 tables 3NF** (`region` à `horaire`), clés primaires/étrangères et index existants | Tables `prevision_prix`, `collecte` et gestion des comptes/flottes clients | Exécution automatisée de l'ETL toutes les `30 min` + mise à jour J+7 | Conservation en base des prix aberrants (`<= 0` ou `> 5 €/L`) sans blocage ETL |
| Rôles PostgreSQL `admin_datacarbu` et `reader_datacarbu` ([01_init_db_and_roles.sql](../../sql/01_init_db_and_roles.sql)) | Couche **API REST**, **Plateforme Web RGAA** et **Agents IA Mastra** | Exposition contrôlée via API REST et cloisonnement par flotte | Aucun accès direct SQL depuis le navigateur ou l'interface web |

## Invariants
- **INV-1 — Passage obligatoire par l'API REST :** L'interface web shall transiter exclusivement par l'API REST sans jamais interroger directement PostgreSQL.
- **INV-2 — Lecture seule IA (`reader_datacarbu`) :** Les agents Mastra shall exécuter leurs requêtes SQL uniquement via le rôle en lecture seule `reader_datacarbu`.
- **INV-3 — Validation humaine obligatoire des alertes :** IF un agent Mastra génère une alerte, THEN le système shall bloquer son envoi jusqu'à approbation humaine explicite.
- **INV-4 — Confidentialité de Mastra Studio :** La plateforme shall maintenir Mastra Studio privé et inaccessible aux utilisateurs finaux et au réseau public.
- **INV-5 — Cloisonnement strict des flottes clients :** Chaque requête authentifiée sur l'API REST ou le cockpit shall retourner uniquement les données de flotte appartenant au compte client authentifié.
- **INV-6 — Exclusion analytique des prix aberrants :** L'API REST, les prévisions et le simulateur shall exclure tout prix `<= 0` ou `> 5 €/L` des calculs.
- **INV-7 — Traçabilité des prix aberrants :** Le Collecteur shall conserver les prix `<= 0` ou `> 5 €/L` dans la table `prix` pour audit.
- **INV-8 — Plancher accessibilité RGAA :** Tout écran web mis en pilote shall respecter les critères critiques d'accessibilité RGAA définis au seuil Passable de `OKR-2`.

## Shared nouns and seams
| Nom partagé | Définition métier | États principaux | Source de vérité |
| :--- | :--- | :--- | :--- |
| **Station** | Point de vente carburant identifié par `id_pdv` et rattaché à une `Commune` COG 2026 | `Ouverte` / `Fermeture Temporaire ('T')` / `Fermeture Définitive ('D')` | PostgreSQL (`station`) |
| **Prix** | Relevé tarifaire horodaté par `Station` et `Carburant` | `Valide (0 < prix <= 5)` / `Aberrant (audit seul)` | PostgreSQL (`prix`) |
| **Rupture** | Indisponibilité déclarée d'un `Carburant` dans une `Station` | `Active (rupture_fin IS NULL)` / `Clôturée` | PostgreSQL (`rupture`) |
| **Horaire & Automate** | Créneaux journaliers (`horaire`) et présence du service `'Automate CB 24/24'` | `Ouvert maintenant` / `24/24` / `Fermé` | PostgreSQL (`horaire`, `station_service`) |
| **Collecte** | Exécution planifiée toutes les `30 min` de l'ingestion temps réel | `En cours` / `Succès` / `Échec` | PostgreSQL (`collecte`) |
| **Prévision J+7** | Estimation hebdomadaire par département et carburant avec erreur `MAE` | `Calculée` / `Publiée` | PostgreSQL (`prevision_prix`) |
| **Compte & Flotte** | Organisation cliente pilote (1 parmi 5) et paramètres de sa flotte | `Actif` / `Suspendu` | PostgreSQL (tables comptes/flottes) |
| **Brouillon d'alerte** | Alerte préparée par Mastra soumise à revue humaine Routalis | `À valider` / `Approuvée` / `Rejetée` | Stockage applicatif / file HITL |

```mermaid
erDiagram
    STATION ||--o{ PRIX : "publie"
    STATION ||--o{ RUPTURE : "declare"
    STATION ||--o{ HORAIRE : "definit"
    CARBURANT ||--o{ PRIX : "concerne"
    CARBURANT ||--o{ RUPTURE : "touche"
    CARBURANT ||--o{ PREVISION_PRIX : "estime"
    COMPTE_CLIENT ||--o{ FLOTTE : "possede"
    COLLECTE ||--o{ PRIX : "trace"
```

**Frontières externes (Seams) :**

| Système / Contrat externe | Ce qui traverse | Propriétaire en face |
| :--- | :--- | :--- |
| **API Prix Carburants v2** (`data.economie.gouv.fr`) | Flux XML/JSON temps réel (stations, prix, ruptures, horaires) toutes les `30 min` | Ministère de l'Économie (Open Data) |
| **Référentiels INSEE COG 2026 & API Géo / BAN** | Codes communes, populations, géocodage d'adresse de secours | INSEE / IGN / Etalab |
| **PostgreSQL `datacarbu` (`admin_datacarbu` / `reader_datacarbu`)** | Écritures ETL/comptes (`admin`), lectures REST/Mastra (`reader`) | Socle Data DataCarbu |
| **Mastra Studio (Privé)** | Supervision interne des agents, exécution du jeu des 20 questions, file HITL | Équipe IA Routalis |

```mermaid
flowchart LR
    GOV["API Prix Carburants v2 (30 min)"] -->|"Flux temps réel"| COL["Worker Collecte + J+7 (admin_datacarbu)"]
    INSEE["Référentiels INSEE COG + BAN + API Géo"] -->|"Référentiels"| DB[("PostgreSQL datacarbu\n14 tables + collecte + prevision_prix + comptes")]
    COL -->|"INSERT / ON CONFLICT"| DB
    DB -->|"SELECT filtré (0 < prix <= 5)"| API["API REST (Auth & Cloisonnement Flotte)"]
    API <-->|"HTTPS / JSON"| WEB["Plateforme Web RGAA (Mobile & PC)"]
    DB -->|"SELECT uniquement (reader_datacarbu)"| MASTRA["Agents Mastra + Studio Privé"]
    MASTRA -->|"Brouillon d'alerte"| HITL["File Validation Humaine (Routalis)"]
    HITL -->|"Envoi approuvé"| API
```

## Journeys
- **UJ-1 — Conducteur : trouver une station disponible en < 10 s (`E02`) :** Un conducteur ouvre la plateforme web sur mobile ou PC → saisit sa commune/code postal ou géolocalisation et son carburant → choisit optionnellement l'évitement autoroute → consulte les stations ouvertes, sans rupture active, classées par prix croissant.
- **UJ-2 — Gestionnaire client : piloter et simuler sa flotte (`E02`, `E03`) :** Un gestionnaire se connecte à son compte cloisonné (`INV-5`) → inspecte l'historique des prix et les prévisions J+7 (`MAE` affichée) → ajuste les paramètres de sa flotte dans le simulateur → obtient une estimation d'économies annuelles.
- **UJ-3 — Worker : synchroniser les prix et calculer J+7 toutes les 30 min (`E01`) :** Le planificateur déclenche l'ETL toutes les `30 min` → ingère les relevés `data.economie.gouv.fr` v2 sans bloquer sur d'éventuels prix aberrants (`INV-6`, `INV-7`) → met à jour `prevision_prix` → trace le passage dans `collecte`.
- **UJ-4 — Opérateur Routalis : interroger Mastra et valider une alerte (`E04`) :** Un opérateur pose une question analytique à l'agent Mastra (exécutée via `reader_datacarbu`) → vérifie la réponse chiffrée → examine un brouillon d'alerte en file d'attente (`INV-3`) → approuve ou rejette avant toute diffusion client.

```mermaid
flowchart TD
    A["UJ-1 Conducteur (Mobile/PC)"] --> B["API REST (Auth + Filtres Disponibilité & 0 < prix <= 5)"]
    C["UJ-2 Gestionnaire (Flotte Cloisonnée)"] --> B
    B --> D[("PostgreSQL datacarbu")]
    E["UJ-3 Worker 30 min"] -->|"admin_datacarbu"| D
    F["UJ-4 Opérateur Routalis"] --> G["Agent Mastra (reader_datacarbu)"]
    G -->|"Brouillon"| H{"Validation humaine ?"}
    H -->|"Oui"| I["Diffusion client"]
    H -->|"Non"| J["Archivage / Rejet"]
```

## Capabilities Matrix
| ID | Capacité produit | Owning Epics | OKRs Moved |
| :--- | :--- | :--- | :--- |
| **CAP-1** | Collecte temps réel automatisée (`30 min`), journalisation `collecte` et calcul prévisions J+7 | `E01` | `OKR-3` |
| **CAP-2** | Accès sécurisé par API REST, gestion des comptes et cloisonnement strict par flotte client | `E02`, `E03` | `OKR-5` |
| **CAP-3** | Recherche géolocalisée et carte interactive conducteur (< 10 s, disponibilité réelle, hors autoroute, RGAA) | `E02` | `OKR-1`, `OKR-2` |
| **CAP-4** | Cockpit gestionnaire : historique tarifaire, prévisions J+7 (`MAE`) et simulateur d'économies flotte | `E03` | `OKR-2`, `OKR-6` |
| **CAP-5** | Agents IA Mastra en lecture seule (`reader_datacarbu`), test 20 questions et validation humaine des alertes | `E04` | `OKR-4`, `OKR-5` |

## Epic map
*Epic recommandé en premier : **`E01`** (alimentation fiable toutes les 30 min), suivi immédiatement de **`E02`** (valeur terrain conducteur `< 10 s` + API REST et comptes).* `[ASSUMPTION: découpage en 4 epics verticaux et maintien de l'authentification/API dans E02 à confirmer avec Inès Garnier.]`

### E01: Collecte automatisée (30 min) & Prévisions J+7
- **Capacité :** `CAP-1` — Synchronisation continue du flux `data.economie.gouv.fr` v2 dans les 14 tables existantes, ajout des tables `collecte` et `prevision_prix`, et calcul automatisé J+7.
- **Vérification :** `48` exécutions/jour réussies journalisées dans `collecte` sans perte ni blocage sur prix aberrants, et `prevision_prix` rafraîchie avec sa métrique `MAE`.
- **OKRs :** `OKR-3`, `OKR-5` | **Dépendances :** Socle PostgreSQL 3NF existant ([02_create_schema.sql](../../sql/02_create_schema.sql)).
- *Saved for this epic:* Exécution toutes les 30 min ; ajout uniquement de `prevision_prix` et `collecte` en plus du schéma 14 tables existant.

### E02: Plateforme Web Conducteur (< 10 s), API REST & Comptes Clients
- **Capacités :** `CAP-2`, `CAP-3` — Mise en place de l'API REST obligatoire (`INV-1`), authentification et cloisonnement des comptes/flottes (`INV-5`), et interface web responsive RGAA permettant la recherche cartographique et la liste des stations disponibles les moins chères.
- **Vérification :** Un conducteur authentifié sur mobile ou PC trouve en `< 10 s` la station ouverte sans rupture et hors autoroute la moins chère ; aucune requête SQL directe depuis le front-end.
- **OKRs :** `OKR-1`, `OKR-2`, `OKR-5` | **Dépendances :** `E01` (données fraîches en base).
- *Saved for this epic:* Priorité mobile + PC en web responsive (pas d'appli native en v1) ; refus de tout design générique non conforme RGAA ; audit OWASP propre.

### E03: Cockpit Gestionnaire, Historique & Simulateur Flotte
- **Capacités :** `CAP-2`, `CAP-4` — Tableau de bord dédié au gestionnaire client (strictement limité à sa flotte), restitution de l'historique tarifaire et des prévisions J+7, et simulateur d'économies annuelles paramétrable.
- **Vérification :** Chaque client pilote visualise uniquement sa flotte et génère une simulation d'économies cohérente avec les écarts réels en base ; conformité RGAA validée.
- **OKRs :** `OKR-2`, `OKR-6` | **Dépendances :** `E02` (API REST & authentification flotte) et `E01` (`prevision_prix`).
- *Saved for this epic:* Inclusion des fonctions Must-have uniquement (historique, simulation flotte).

### E04: Agents IA Mastra supervisés & Validation Humaine
- **Capacité :** `CAP-5` — Déploiement des agents Mastra connectés exclusivement via `reader_datacarbu` (`INV-2`), maintien de Mastra Studio privé (`INV-4`), et workflow de file d'attente imposant la validation humaine avant tout envoi d'alerte (`INV-3`).
- **Vérification :** Passage réussi du jeu de test des `20` questions sans erreur critique, Mastra Studio inaccessible publiquement, et `0` alerte diffusée sans approbation humaine.
- **OKRs :** `OKR-4`, `OKR-5` | **Dépendances :** `E01` (base à jour) et `E02` (comptes/API pour le routage des alertes).
- *Saved for this epic:* Mastra Studio reste strictement privé ; aucun serveur MCP public.

## Deferred decisions and risks
| ID | Question ouverte / Décision différée | Propriétaire | Échéance / Epic |
| :--- | :--- | :--- | :--- |
| **OQ-1** | Validation des bornes exactes **Passable / Good / Excellent** marquées `[ASSUMPTION]` dans `OKR-1` à `OKR-6` | Équipe dirigeante (Antoine, Inès, Karim, Léa) | Avant démarrage `E02` |
| **OQ-2** | Maintien de l'authentification/API dans `E02` ou extraction en epic technique dédié | Inès Garnier / Tech Lead | Inception `E02` |
| **OQ-3** | Définition du jeu officiel des **20 questions** et critères exacts d'« erreur critique » | Karim Haddad | Inception `E04` |
| **OQ-4** | Mode de provisionnement des comptes des 5 clients pilotes (création manuelle Routalis, rôles exacts) | Inès Garnier & Antoine Mercier | Inception `E02` |

**Jalons de validation jury (Gates) :**

| Jalon | Critère de passage | Validateur | Échéance |
| :--- | :--- | :--- | :--- |
| **Gate Collecte & Data** | Collecte 30 min stable et table `prevision_prix` peuplée | Inès Garnier & Karim Haddad | Fin `E01` |
| **Gate Terrain & RGAA** | Recherche `< 10 s` mobile/PC et contrôle RGAA critique | Léa Fontaine | Fin `E02` / `E03` |
| **Gate Sécurité & IA** | Audit OWASP propre (`0` Critique/Haute) + `20/20` sans erreur critique | Inès Garnier & Karim Haddad | Fin `E04` / Pré-pilote |
| **Gate Valeur Pilote** | Bilan économies flotte sur les 5 clients pilotes | Antoine Mercier | J+30 pilote |

**Risques transverses :**
- **Indisponibilité temporaire de `data.economie.gouv.fr` v2 :** bascule automatique sur les dernières données persistées en base avec affichage de l'horodatage du dernier relevé valide dans `collecte`.
- **Décalage de crédibilité sur les prévisions J+7 :** le modèle endogène ne battant pas encore la référence naïve lors des retournements (`MAE` `0,0543` vs `0,0488 €/L` sur Gazole), la plateforme affiche explicitement la comparaison `MAE` en attendant l'apport du Brent (v2).
- **Surcharge de périmètre avant le pilote :** tout ajout non Must-have (appli mobile native, paiement, MCP public) est systématiquement bloqué au profit du chemin critique `E01` → `E02`.
