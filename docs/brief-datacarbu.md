---
title: "DataCarbu — Product Brief"
template: brief
label: "Product Brief"
version: 1.4.0
status: draft
created: "2026-12-15"
updated: "2026-12-15"
sources:
  - "../../Projet DataCarbu.pdf"
  - "../../verification_integrite.txt"
  - "../../sql/02_create_schema.sql"
  - "../../etape2_python/2_5_python_statistiques_122026.pdf"
  - "../../etape3_methodes/2_6_veille_methodes_122026.pdf"
  - "../../2_7_brief_prd_bmad_122026.md"
---

# DataCarbu — Product Brief

## Executive summary
<!-- open -->
DataCarbu est une plateforme B2B d'aide à la décision carburant destinée à [ASSUMPTION: Routalis (38 000 véhicules, 2 400 entreprises clientes), avec un lancement initial sur 5 clients pilotes]. Elle transforme les flux publics français (prix carburants `data.economie.gouv.fr` v2, référentiels INSEE COG 2026, API Géo et API Adresse BAN), déjà consolidés dans une base PostgreSQL normalisée en 3NF de 14 tables (`datacarbu`, `14 620` stations et `2 766 397` relevés valides sur le S1 2026), en recommandations exploitables sur la route comme au bureau.

Les analyses réalisées sur le S1 2026 ([2_5_python_statistiques_122026.pdf](../../etape2_python/2_5_python_statistiques_122026.pdf)) prouvent un gisement d'économies immédiat : éviter l'autoroute sur le Gazole (`+0,129 €/L` en moyenne, `2,098` vs `1,969 €/L`, *p* < 10⁻³⁰⁰) économise `9 966 €/an` pour une flotte de `50` véhicules (`90 000 L/an`), et cibler la station la moins chère de la commune (`-0,044 €/L`) ajoute `3 983 €/an`. En v1, DataCarbu vise à livrer cette valeur sans risque opérationnel : orientation rapide du conducteur vers une station réellement ouverte et approvisionnée, pilotage gestionnaire avec simulateur d'économies, et [ASSUMPTION: assistance IA Mastra en lecture seule soumise à validation humaine obligatoire].

## Problem
<!-- open -->
Les gestionnaires de flottes et leurs conducteurs subissent les écarts de prix et la volatilité des carburants sans outil fiable intégrant à la fois le coût réel, la disponibilité en station et le pilotage budgétaire :

- **Surcoût autoroutier et dispersion locale :** sur le S1 2026, le Gazole coûte en médiane `2,090 €/L` sur autoroute contre `1,999 €/L` sur route (moyenne `2,098` vs `1,969 €/L`), et le pic hebdomadaire du mercredi (`1,9952 €/L`) dépasse nettement la fin de semaine (samedi `1,9659 €/L`). Sans guidage, les conducteurs choisissent au hasard ou sur axe concédé.
- **Risque d'échec au ravitaillement :** se fier au seul dernier prix affiché expose le conducteur à une station fermée (`fermeture_type` `'D'` ou `'T'`), hors horaires d'ouverture (`horaire` sans `Automate CB 24/24`) ou en rupture active sur son carburant (`rupture_fin IS NULL`).
- **Données publiques brutes inutilisables en l'état :** l'extraction brute présente des anomalies documentées ([Projet DataCarbu.pdf](../../Projet%20DataCarbu.pdf)) — `1 871` variantes orthographiques de villes, `30` incohérences entre le marqueur `automate_24_24` et le service réel, ruptures antérieures à 1980, et nécessité de conserver d'éventuels prix aberrants (`<= 0` ou `> 5 €/L`) pour audit tout en les excluant des classements.
- **Absence d'outil d'aide à la vente chiffré :** [ASSUMPTION: les chargés de clientèle Routalis manquent de simulations personnalisées par taille de flotte et zone géographique lors des bilans et appels d'offres].

## Solution
<!-- open -->
DataCarbu expose le socle PostgreSQL 3NF ([sql/02_create_schema.sql](../../sql/02_create_schema.sql)) à travers trois expériences complémentaires :

1. **Recherche conducteur (< 10 s visé) :** localisation instantanée par position, commune ou code postal (`code_postal_commune`, API Adresse BAN) des stations les moins chères pour un carburant donné, en excluant les fermetures actives, les ruptures en cours et les stations fermées à l'heure de requête, avec exclusion en un clic des aires d'autoroute (`type_implantation = 'A'`).
2. **Cockpit gestionnaire & simulateur :** suivi des écarts par département/réseau/jour de semaine, estimation annuelle des économies selon la taille de flotte et la part autoroutière évitée, et affichage des tendances/prévisions J+7 (`prevision_prix`) avec leur marge d'erreur transparente.
3. **Veille assistée par IA supervisée :** [ASSUMPTION: agents Mastra connectés exclusivement via le rôle SQL lecture seule `reader_datacarbu`, préparant des brouillons d'alertes (hausses régionales, ruptures critiques) obligatoirement validés par un humain avant diffusion aux clients].

## What makes it different
<!-- open -->
Face aux comparateurs grand public (`prix-carburants.gouv.fr` et équivalents) ou aux portails fermés des pétroliers :

- **Indépendance multi-enseignes et modèle 3NF vérifié :** intégrité référentielle complète sur les 14 tables et les référentiels INSEE COG 2026 (`0` orphelin, `0` doublon vérifiés dans [verification_integrite.txt](../../verification_integrite.txt)), avec règle explicite sur les valeurs aberrantes (`0 < prix_carburant <= 5`).
- **Disponibilité réelle avant le prix facial :** croisement natif des prix, des ruptures actives (`rupture`), des fermetures et des horaires/automates 24/24 pour éviter le déplacement inutile.
- **Honnêteté prédictive :** à la différence d'outils survendant des prédictions opaques, DataCarbu affiche la métrique `MAE` face à la référence naïve (`0,0488 €/L` naïve vs `0,0543 €/L` Ridge sur Gazole en juin 2026) en attendant l'apport de variables exogènes (Brent).
- **IA sous contrôle humain strict :** [ASSUMPTION: 0 envoi autonome et isolation stricte en lecture SQL via `reader_datacarbu`, évitant toute hallucination tarifaire auprès des clients B2B].

## Who it serves
<!-- open -->
| Persona | Besoin principal | Ce qu'un usage réussi permet |
| :--- | :--- | :--- |
| **Conducteur de flotte** *(priorité terrain)* [ASSUMPTION: 38 000 véhicules Routalis] | Faire le plein rapidement au plus bas prix réel sans détour inutile | Trouve en **< 10 s** une station ouverte, sans rupture sur son carburant, hors autoroute |
| **Gestionnaire de flotte** *(client B2B)* [ASSUMPTION: 2 400 entreprises / 5 clients pilotes en v1] | Réduire le budget carburant et objectiver les consignes conducteurs | Visualise les écarts régionaux/réseau et oriente les pleins vers les jours et axes optimaux |
| **Chargé de clientèle / Opérateur Routalis** *(interne)* [ASSUMPTION: rôle interne à confirmer] | Argumenter la valeur en rendez-vous client et sécuriser les alertes | Simule les économies par flotte en quelques secondes et valide les alertes IA avant envoi |

## Success criteria
<!-- open -->
- **Rapidité conducteur :** temps de réponse bout en bout **< 10 s** [ASSUMPTION: objectif P95 < 2 s sur les `14 620` stations].
- **Fiabilité & fraîcheur des données :** `0 %` de prix aberrants (`<= 0` ou `> 5 €/L`) dans les classements ou statistiques ; `0` orientation vers une station déclarée fermée ou en rupture active ; [ASSUMPTION: latence de synchronisation temps réel <= 15 min].
- **Impact économique mesurable :** [ASSUMPTION: économie simulée/constatée de `150 € à 280 €/véhicule/an` sur le périmètre pilote] (référence analytique S1 2026 : `~279 €/véhicule/an` combinés pour `50` véhicules via `9 966 €` autoroute + `3 983 €` ciblage communal).
- **Contrôle IA :** [ASSUMPTION: `100 %` des alertes générées par l'IA validées manuellement avant diffusion (0 envoi autonome)].

## Scope
<!-- open -->
| Périmètre v1 (Pilote) | Hors périmètre v1 (v2+) |
| :--- | :--- |
| Ingestion idempotente flux `data.economie.gouv.fr` v2 + base 3NF (`14` tables + `collecte`) | Paiement embarqué / carte carburant virtuelle |
| Recherche conducteur (< 10 s) : prix le plus bas, filtres carburants/services, exclusion autoroute, ruptures et horaires | Remontée télématique OBD-II temps réel depuis les véhicules |
| Simulateur d'économies flotte paramétrable basé sur les écarts réels en base | Calcul d'itinéraires multi-étapes poids lourds avec gabarits routiers |
| [ASSUMPTION: Historique & prévisions J+7 (`prevision_prix`) avec affichage `MAE` vs naïf] | Enrichissement prédictif par les cours exogènes du Brent |
| [ASSUMPTION: Agents IA Mastra (`reader_datacarbu`) avec file de validation humaine] | Envoi autonome non supervisé d'alertes ; géocodage massif / bornes électriques étendues |

## Vision
<!-- open -->
À horizon v2+, DataCarbu peut évoluer d'un outil de recherche et de suivi tarifaire vers un véritable copilote multi-énergies de la mobilité flotte : intégration des cours du pétrole brut (Brent) pour dépasser la référence naïve en prévision J+7 [ASSUMPTION: couverture progressive des bornes de recharge électrique et couplage éventuel aux données télématiques de consommation réelle].

## Open questions
<!-- open -->
1. **Contexte client & enjeu :** Confirmez-vous le positionnement pour **Routalis** (`38 000` véhicules, `2 400` entreprises) avec un démarrage ciblé sur **5 clients pilotes** ([2_6_veille_methodes_122026.pdf](../../etape3_methodes/2_6_veille_methodes_122026.pdf)), ou s'agit-il d'un produit autonome / démonstrateur ?
2. **Priorité pilote v1 :** Pour ces 5 clients pilotes, quel persona prime au jour 1 (**Conducteur** vs **Gestionnaire**), et les briques **prévision J+7** et **agents IA Mastra** doivent-elles déjà faire partie de la v1 ou passer en v2 ?
3. **Architecture cible :** Confirmez-vous le choix **Mastra** (TypeScript) + hébergement VPS **Coolify/Dokploy** issu de [2_7_brief_prd_bmad_122026.md](../../2_7_brief_prd_bmad_122026.md), ainsi que le seuil de latence temps réel (`<= 15 min`) et le niveau de conformité RGPD/RGAA visés dès le pilote ?
