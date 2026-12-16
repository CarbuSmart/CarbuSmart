---
title: "DataCarbu — Trace du cadrage BMAD et des révisions humaines"
status: final
created: "2026-12-15"
updated: "2026-12-15"
sources:
  - "./prd-datacarbu.md"
  - "../../etape3_methodes/a relire et corriger/brief-datacarbu.md"
---

# Annexe : Trace du cadrage BMAD et des révisions humaines

Document compagnon de [prd-datacarbu.md](./prd-datacarbu.md).

## 1. Arbitrages humains lors de l'entretien de cadrage (Agent Chef de Produit – BMAD)

Lors de la phase de définition du contrat PRD, l'agent Chef de Produit (`@pm`) a soumis trois axes de cadrage afin de verrouiller le périmètre avant la rédaction des spécifications :

* **Question 1 (Existant & périmètre du pilote) :** Confirmation du maintien du schéma PostgreSQL à 14 tables et sélection des Epics retenus pour la v1 destinée à Routalis (5 clients pilotes).
  * **Arbitrage retenu :** Maintien intact du socle relationnel à 14 tables (complété uniquement par la table `prevision_prix`, le journal de collecte `collecte` et la gestion des comptes clients). Restriction stricte de la v1 aux fonctionnalités *Must have* : collecte automatisée (`30 min`) avec prévision J+7, plateforme web responsive (carte, station ouverte et approvisionnée la moins chère, historique, simulateur d'économies flotte) et système multi-agents Mastra. Report en v2 de l'application mobile native, du paiement intégré et de l'exposition publique d'un serveur MCP.
* **Question 2 (Critères de succès & évaluation) :** Définition des preuves concrètes de réussite du pilote et des parties prenantes évaluatrices.
  * **Arbitrage retenu :** Temps de recherche d'une station inférieur à `10 secondes` sur mobile et PC, stabilité de la collecte automatisée, réussite du jeu d'évaluation de `20 questions` pour les agents Mastra, et conformité à l'audit de sécurité OWASP. Validation assurée par Antoine Mercier (valeur métier et économies flotte), Inès Garnier (architecture et sécurité), Karim Haddad (prévisions et agents IA) et Léa Fontaine (ergonomie et accessibilité RGAA).
* **Question 3 (Règles absolues & exclusions) :** Définition des invariants techniques, métier et de gouvernance qu'aucun Epic ne doit enfreindre.
  * **Arbitrage retenu :** Cloisonnement strict (aucun accès direct du front-end à PostgreSQL, passage obligatoire par l'API REST ; interrogation de la base par les agents IA uniquement via le compte lecture seule `reader_datacarbu`), validation humaine obligatoire avant tout envoi d'alerte par un agent, maintien de Mastra Studio en réseau privé, isolation stricte des données par client, exclusion des prix aberrants (`<= 0` ou `> 5 €/L`) dans tous les calculs, et refus de toute interface non conforme au RGAA ou fonctionnalité hors périmètre.

---

## 2. Journal des corrections après relecture du brouillon généré par l'IA

| Section / Élément | Proposition initiale de l'agent BMAD | Correction / Ajout effectué | Justification métier ou technique |
| :--- | :--- | :--- | :--- |
| **Découpage des Epics (`Epic map`)** | Découpage provisoire en **5 Epics** séparant la collecte/API (`E01`) des prévisions J+7 (`E04`), avec possibilité de reporter J+7 ou Mastra en v2. | Consolidation en **4 Epics verticaux (`E01`–`E04`)** : intégration de la prévision J+7 dans la collecte auto `30 min` (`E01`) et maintien des agents Mastra en Must-have v1 (`E04`). | Aligner la livraison pilote des 5 clients sur les fonctions jugées indispensables dès la v1, sans sur-découpage horizontal. |
| **Impact sur la base (`Scope and non-goals`)** | Mention générale du maintien des 14 tables PostgreSQL 3NF existantes. | Précision explicite des **3 seuls ajouts autorisés** en base : `prevision_prix`, `collecte` et gestion des comptes clients ; report du serveur MCP public et de l'appli mobile native en v2. | Préserver l'intégrité du socle 3NF validé à l'Étape 1 tout en maîtrisant le périmètre pilote. |
| **Cloisonnement & gouvernance IA (`Invariants` & `OKRs`)** | Proposition ouverte demandant les règles critiques et critères de succès avant chiffrage. | Verrouillage de **8 invariants EARS (`INV-1`–`INV-8`)** : passage obligatoire par l'API REST, Mastra en `reader_datacarbu`, Mastra Studio privé, validation humaine des alertes, isolation par client, filtrage/traçabilité `(0, 5]`, plancher RGAA ; ajout du test **20 questions** (`OKR-4`) et des 4 évaluateurs nommés. | Répondre aux exigences de sécurité OWASP, RGAA et fiabilité IA fixées par le jury (Antoine Mercier, Inès Garnier, Karim Haddad, Léa Fontaine). |
| **Contrôle qualité & schémas (`spec_lint.py`, `Shared nouns`)** | Première rédaction de `INV-1`, `INV-3` et `INV-6` dépassant 25 mots ou cumulant deux clauses `shall`, et absence de diagramme ER. | Scission de `INV-6`/`INV-7` en règles atomiques (`0` alerte `spec_lint.py`) et ajout du diagramme `erDiagram` + tableau des coutures externes. | Garantir des invariants non ambigus et vérifiables avant le passage au Product Owner (`bmad-agent-po`). |
