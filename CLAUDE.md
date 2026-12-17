# CLAUDE.md — Briefing permanent CarbuSmart (DATACarbu)

## 1. Contexte et documents de référence

**CarbuSmart** (nom interne : *DATACarbu*) est la plateforme d'optimisation et de suivi des prix carburants conçue pour **Routalis**.
Elle équipe une flotte de **38 000 véhicules** répartis sur **2 400 entreprises clientes**, avec un **lancement pilote sur 5 clients**.
Le système ingère les flux officiels (XML/CSV et API temps réel) dans une base PostgreSQL 3NF pour alimenter prévisions, alertes et tableaux de bord.
L'objectif métier est de réduire les coûts carburant tout en offrant une interface fiable, lisible sur le terrain et conforme au RGPD.

- PRD : [`docs/prd-datacarbu.md`](docs/prd-datacarbu.md)
- Dictionnaire des données : [`docs/dico_donnees.xlsx`](docs/dico_donnees.xlsx)
- Schéma relationnel 3NF : [`docs/2_2_schema_122026.pdf`](docs/2_2_schema_122026.pdf)
- Architecture technique : `docs/architecture.md` *(à compléter lors de la phase d'architecture)*
- Conception des agents : `docs/agents-design.md` *(à compléter lors de la phase agents)*
- Maquettes UI/UX : `[LIEN_FIGMA_A_COMPLETER]`

## 2. Stack technique et structure du monorepo

- **Base de données :** PostgreSQL 16+ (14 tables 3NF + `collecte`, `prevision_prix`, comptes clients).
- **ETL & Data Science :** Python 3.12+ (`pandas`, `psycopg`, `sqlalchemy`, `requests`, `scipy`, `scikit-learn`).
- **API & Agents IA :** API REST **NestJS** (TypeScript) ; Agents IA **Mastra** (TypeScript) avec **Groq** (`@ai-sdk/groq`, configuré via `GROQ_MODEL` et `GROQ_API_KEY`).
- **Front-end & Auth :** **React + TypeScript + Vite** (conformité **RGAA 4.1**) ; authentification **Keycloak**.
- **Infra & Déploiement :** **Docker / Coolify** sur VPS OVHcloud France.

```text
CarbuSmart/
├── sql/          # Scripts PostgreSQL (init, schéma 3NF, chargement, vérifications, analyses)
├── etl/          # Pipeline ETL Python idempotent et requirements.txt
├── notebooks/    # Notebooks Jupyter d'exploration, statistiques et synthèse
├── plateforme/   # API REST NestJS et Front-end React + Vite (monorepo applicatif)
├── agents/       # Agents et workflows IA Mastra (outils typés Zod)
├── docs/         # PRD, dictionnaire, schéma 3NF, livrables PDF et runbooks
└── _bmad/        # Configuration et skills BMAD du workspace
```

## 3. Commandes utiles

- **PostgreSQL (init & vérifications) :**
  ```bash
  psql -U postgres -f sql/01_init_db_and_roles.sql
  psql -U admin_datacarbu -d datacarbu -f sql/02_create_schema.sql
  psql -U admin_datacarbu -d datacarbu -f sql/03_load_data.sql
  psql -U admin_datacarbu -d datacarbu -f sql/04_verifications.sql
  psql -U reader_datacarbu -d datacarbu -f sql/05_requetes_analyse.sql
  ```
- **Python (ETL & tests) :**
  ```bash
  pip install -r etl/requirements.txt
  python etl/etl_chargement_xml.py
  pytest
  ```
- **TypeScript / React (API, Agents, Front) :**
  ```bash
  npm install
  npm run dev
  npm run build
  npm test
  ```
- **Cycle de déploiement Coolify :**
  PR vers `main` -> build et déploiement automatique en préproduction (`preprod.*`) -> validation -> promotion de l'image Docker vers la production (`app.*` / `api.*`).

## 4. Conventions de code, nommage et Git

- **SQL :** `snake_case` strict, sans accents ni caractères spéciaux.
- **Python :** respect strict de **PEP 8** (typage et docstrings sur les fonctions publiques).
- **TypeScript / React :** `camelCase` (variables/fonctions), `PascalCase` (classes/composants/types), noms de fichiers en `kebab-case`. Validation **Zod** obligatoire sur tous les outils Mastra.
- **Branches Git :** `feat/<epic>-<description>`, `fix/<description>`, `docs/<description>`.
- **Commits :** format **Conventional Commits** (`feat(api): ...`, `fix(etl): ...`, `docs: ...`).

## 5. Règles absolues (invariants)

1. **Aucun secret ni donnée brute dans Git** (`.env`, clés API, `.csv`, `.xlsx`, `.zip` hors `docs/dico_donnees.xlsx`) — *évite toute fuite d'identifiants et la saturation du dépôt.*
2. **Aucune modification directe en production** (passage obligatoire par PR et préproduction) — *garantit la traçabilité, la revue de code et l'absence de régression.*
3. **Aucune écriture en base hors migrations et ETL** (le front passe uniquement par l'API REST ; les agents Mastra utilisent le rôle lecture seule `reader_datacarbu`) — *préserve l'intégrité du modèle 3NF et limite le périmètre d'impact.*
4. **Conservation des prix aberrants (`<= 0` ou `> 5 €/L`) en base, mais exclusion systématique (`prix > 0 AND prix <= 5`) dans tous les calculs et affichages** — *assure la traçabilité d'audit tout en évitant de fausser les statistiques et alertes.*
5. **Validation humaine obligatoire (Human-in-the-Loop)** avant tout envoi d'alerte ou rapport client par un agent ou workflow — *empêche les communications erronées ou hallucinations auprès des clients.*
6. **Cloisonnement strict par `entreprise_id` et zéro donnée nominative transmise à l'API LLM (Groq)** — *garantit l'isolation multi-tenant et la conformité RGPD.*
7. **Respect strict des maquettes Figma et du RGAA 4.1** (contrastes élevés pour lecture en plein soleil en < 10 s, aucun design IA générique) — *assure l'accessibilité et l'utilisabilité terrain pour les conducteurs et gestionnaires.*
8. **Tests automatisés obligatoires** pour toute nouvelle fonctionnalité — *sécurise les évolutions continues sur une flotte critique de 38 000 véhicules.*

## 6. Définition de « Terminé » (Definition of Done)

- [ ] Toutes les règles absolues (section 5) sont respectées et vérifiées.
- [ ] Les critères d'acceptation de la story / ticket sont validés.
- [ ] Les tests unitaires, d'intégration et E2E pertinents passent sans erreur.
- [ ] La Pull Request est relue, approuvée et fusionnée sur `main`.
- [ ] Le déploiement est vérifié en préproduction (`preprod.*`) avant promotion.
