# Feuille de route — CarbuSmart (DATACarbu)

Ce document décline le PRD ([`docs/prd-datacarbu.md`](prd-datacarbu.md)) en **4 Epics**, **13 User Stories** (`US-1.1` à `US-4.4`), un **planning en 4 sprints d'une semaine** relié aux **4 jalons (Milestones)** jusqu'à la démonstration aux **5 clients pilotes** de Routalis, ainsi que le **registre des risques**.

---

## 1. Découpage en Epics et User Stories

### E01 — Collecte & Prévisions J+7 (`CAP-1` | OKRs : `OKR-3`, `OKR-5`)
*Alimentation continue toutes les 30 min depuis `data.economie.gouv.fr` v2 et calcul des prévisions J+7.*

| ID | User Story | Critères d'acceptation | Dépendances |
| :--- | :--- | :--- | :--- |
| **US-1.1** | **Migration BDD (tables `collecte`, `prevision_prix`, comptes)** — En tant que Tech Lead, je veux ajouter les tables de traçabilité, prévision et comptes clients au schéma 3NF existant sans altérer les 14 tables de base. | - Script de migration idempotent exécutable sur PostgreSQL 16+.<br>- Tables `collecte`, `prevision_prix`, `compte_client` et `flotte` créées avec clés étrangères et index.<br>- Rôles `admin_datacarbu` (écriture) et `reader_datacarbu` (lecture seule) maintenus. | Socle SQL (`02_create_schema.sql`) |
| **US-1.2** | **Worker ETL temps réel (30 min)** — En tant qu'opérateur, je veux que l'ETL ingère automatiquement les flux XML/JSON `data.economie.gouv.fr` v2 toutes les 30 min afin de garantir des prix à jour. | - 48 exécutions/jour planifiées avec journalisation dans `collecte` (statut, horodatage, lignes insérées).<br>- Taux de succès ≥ 98 % sur 14 jours (`OKR-3`).<br>- Prix aberrants (`<= 0` ou `> 5 €/L`) conservés en base pour audit (`INV-7`) sans bloquer l'ETL. | `US-1.1` |
| **US-1.3** | **Calcul des prévisions J+7 et exposition `MAE`** — En tant que gestionnaire, je veux disposer de prévisions hebdomadaires par département et carburant accompagnées de leur marge d'erreur `MAE`. | - Table `prevision_prix` rafraîchie après collecte.<br>- Calcul et stockage de la `MAE` comparée à la référence naïve (`0,0488 €/L` Gazole).<br>- Aucune prévision publiée sans sa `MAE` mesurée. | `US-1.1`, `US-1.2` |

---

### E02 — Parcours Conducteur (< 10 s), API REST & RGAA (`CAP-2`, `CAP-3` | OKRs : `OKR-1`, `OKR-2`, `OKR-5`)
*Recherche ultra-rapide sur mobile et PC de la station ouverte, sans rupture et hors autoroute la moins chère.*

| ID | User Story | Critères d'acceptation | Dépendances |
| :--- | :--- | :--- | :--- |
| **US-2.1** | **Socle API REST NestJS & filtres métier** — En tant que développeur front, je veux consommer une API REST sécurisée qui filtre les stations disponibles et exclut les prix aberrants. | - Passage obligatoire par l'API REST (`INV-1`, zéro SQL depuis le front).<br>- Exclusion systématique des prix `<= 0` ou `> 5 €/L` (`INV-6`).<br>- Filtres fonctionnels : `rupture_fin IS NULL`, horaires/`Automate CB 24/24`, évitement autoroute, tri prix croissant. | `US-1.1`, `US-1.2` |
| **US-2.2** | **Interface Web Conducteur (Mobile & PC < 10 s)** — En tant que conducteur pilote, je veux trouver en moins de 10 s la station la moins chère autour de moi sur carte et liste. | - Temps de recherche bout en bout `< 10 s` (P95, `OKR-1`).<br>- Saisie commune/CP ou géolocalisation, choix du carburant et option hors autoroute.<br>- Affichage horodatage du dernier relevé valide (`collecte`). | `US-2.1` |
| **US-2.3** | **Conformité accessibilité RGAA 4.1** — En tant que conducteur sur le terrain, je veux une interface lisible en plein soleil et navigable au clavier selon le référentiel RGAA. | - 100 % des critères critiques A/AA validés sans blocage clavier/contraste (`OKR-2`, `INV-8`).<br>- Respect strict des maquettes Figma (aucun design IA générique).<br>- Revue ergonomie/RGAA validée avant ouverture pilote. | `US-2.2` |

---

### E03 — Cockpit Gestionnaire & Keycloak (`CAP-2`, `CAP-4` | OKRs : `OKR-2`, `OKR-5`, `OKR-6`)
*Authentification cloisonnée par entreprise, pilotage des coûts et simulateur d'économies flotte.*

| ID | User Story | Critères d'acceptation | Dépendances |
| :--- | :--- | :--- | :--- |
| **US-3.1** | **Authentification Keycloak & cloisonnement `entreprise_id`** — En tant que gestionnaire client, je veux me connecter de manière sécurisée et n'accéder qu'aux données de ma propre flotte. | - Intégration Keycloak (comptes des 5 clients pilotes provisionnés).<br>- Cloisonnement strict par `entreprise_id` sur chaque requête API (`INV-5`).<br>- Tests d'isolation cross-tenant passants (0 fuite inter-clients). | `US-2.1` |
| **US-3.2** | **Cockpit historique tarifaire & prévisions J+7** — En tant que gestionnaire client, je veux visualiser l'historique des prix et les tendances J+7 (`MAE` incluse) pour anticiper mes achats. | - Graphiques historiques par carburant/département et affichage des prévisions `prevision_prix`.<br>- Mention explicite de la `MAE` sur chaque courbe prédictive.<br>- Respect RGAA 4.1 des composants graphiques. | `US-1.3`, `US-3.1` |
| **US-3.3** | **Simulateur d'économies annuelles flotte** — En tant que gestionnaire client, je veux simuler les économies annuelles sur ma flotte selon la part hors autoroute et le ciblage station. | - Paramétrage taille de flotte, volume annuel et part autoroute.<br>- Calcul basé sur les écarts réels en base (ex. `0,129 €/L` route vs autoroute).<br>- Export/restitution claire pour les 5 clients pilotes (`OKR-6`). | `US-3.1`, `US-3.2` |

---

### E04 — Agents Mastra & Recette Pilote (`CAP-5` | OKRs : `OKR-4`, `OKR-5`)
*Agents IA supervisés en lecture seule, validation humaine obligatoire, audit OWASP et démo pilote.*

| ID | User Story | Critères d'acceptation | Dépendances |
| :--- | :--- | :--- | :--- |
| **US-4.1** | **Agents IA Mastra en lecture seule (`reader_datacarbu`)** — En tant qu'opérateur Routalis, je veux interroger la base en langage naturel via des agents Mastra typés et sécurisés. | - Connexion SQL exclusive via `reader_datacarbu` (`INV-2`) + `REVOKE SELECT` sur tables sensibles (`07_securite_reader_datacarbu.sql`).<br>- Validation `Zod` sur 100 % des outils Mastra.<br>- Fournisseur LLM Groq (`@ai-sdk/groq`) avec zéro donnée nominative et identifiant utilisateur pseudonymisé (DPA RGPD requis). | `US-1.2`, `US-2.1` |
| **US-4.2** | **File de validation humaine (HITL) & Studio privé** — En tant qu'opérateur Routalis, je veux valider manuellement tout brouillon d'alerte avant envoi client et garder Mastra Studio privé. | - Blocage technique de tout envoi sans approbation humaine explicite (`INV-3`).<br>- Mastra Studio inaccessible au réseau public et aux clients (`INV-4`).<br>- Journalisation des décisions (approuvé / rejeté). | `US-4.1`, `US-3.1` |
| **US-4.3** | **Recette automatisée des 20 questions IA** — En tant que Tech Lead / Data Lead, je veux valider la précision des agents sur le jeu officiel de 20 questions avant mise en pilote. | - Score **20/20** sans erreur critique (SQL invalide, fuite cross-client ou hallucination chiffrée) (`OKR-4`).<br>- Exécution reproductible en CI/recette. | `US-4.1`, `US-4.2` |
| **US-4.4** | **Audit OWASP, préproduction Coolify & Démo Pilote** — En tant qu'équipe Routalis, je veux valider la sécurité et déployer la plateforme en préproduction pour la démo aux 5 clients pilotes. | - 0 vulnérabilité Critique ou Haute à l'audit OWASP (`OKR-5`).<br>- Déploiement Docker/Coolify vérifié sur `preprod.*` puis promu.<br>- Démonstration de bout en bout validée auprès des 5 clients pilotes. | `US-2.3`, `US-3.3`, `US-4.3` |

---

## 2. Planning en 4 Sprints (1 semaine / sprint) et Milestones

| Sprint | Période | Epic principal | User Stories | Milestone GitHub associé | Livrable / Critère de sortie |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Sprint 1** | Semaine 1 | `E01` | `US-1.1`, `US-1.2`, `US-1.3` | **M1 — Gate Collecte & Data** | Base migrée (`collecte`, `prevision_prix`), ETL 30 min stable et prévisions J+7 peuplées avec `MAE`. |
| **Sprint 2** | Semaine 2 | `E02` | `US-2.1`, `US-2.2`, `US-2.3` | **M2 — Gate Parcours Conducteur** | API REST NestJS opérationnelle, recherche conducteur `< 10 s` sur mobile/PC et contrôle RGAA 4.1 critique validé. |
| **Sprint 3** | Semaine 3 | `E03` | `US-3.1`, `US-3.2`, `US-3.3` | **M3 — Gate Cockpit & Sécurité** | Auth Keycloak cloisonnée par `entreprise_id`, historique/J+7 et simulateur d'économies flotte opérationnels. |
| **Sprint 4** | Semaine 4 | `E04` | `US-4.1`, `US-4.2`, `US-4.3`, `US-4.4` | **M4 — Gate IA, OWASP & Démo Pilote** | Agents Mastra (`20/20` sans erreur critique), HITL actif, audit OWASP propre (`0` Critique/Haute) et démo aux **5 clients pilotes**. |

---

## 3. Registre des risques et réponses prévues

| Catégorie | Risque identifié | Probabilité | Impact | Réponse / Plan d'atténuation |
| :--- | :--- | :---: | :---: | :--- |
| **Technique** | Indisponibilité temporaire ou changement de schéma de l'API `data.economie.gouv.fr` v2 | Moyenne | Élevé | Bascule automatique sur les dernières données persistées en base avec affichage explicite de l'horodatage du dernier relevé valide dans `collecte`. |
| **Technique** | Décalage de crédibilité sur les prévisions J+7 (`MAE` endogène `0,0543` vs naïve `0,0488 €/L` Gazole) | Élevée | Moyen | Affichage systématique de la `MAE` comparée à la référence naïve sur le cockpit, en attendant l'intégration des cours du Brent en v2. |
| **Technique** | Fuite de données cross-tenant ou erreur SQL/hallucination d'un agent Mastra | Faible | Critique | Rôle PostgreSQL `reader_datacarbu` en lecture seule (`INV-2`), cloisonnement strict `entreprise_id` (`INV-5`), validation `Zod`, jeu de recette `20/20` (`OKR-4`) et HITL obligatoire (`INV-3`). |
| **Délai** | Surcharge de périmètre (*scope creep*) avant la démonstration pilote | Élevée | Élevé | Gel strict du périmètre Must-have v1 : blocage de toute demande v2+ (appli native, paiement, MCP public, Brent) jusqu'au bilan J+30 des 5 clients pilotes. |
| **Délai** | Retard sur l'intégration Keycloak ou la configuration Coolify / OVHcloud | Moyenne | Moyen | Provisionnement anticipé des 5 comptes pilotes dès le Sprint 2 (`OQ-4`) et déploiement continu sur `preprod.*` dès le Sprint 1. |
| **Équipe** | Goulot d'étranglement sur les validations RGAA, OWASP et recette des 20 questions en Sprint 4 | Moyenne | Moyen | Intégration des critères RGAA dès le Sprint 2 (`US-2.3`) et préparation du jeu des 20 questions dès l'inception (`OQ-3`) pour éviter l'effet tunnel en fin de Sprint 4. |
