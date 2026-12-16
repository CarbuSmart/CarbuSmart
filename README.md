# CarbuSmart / DATACarbu

Projet d'ingénierie de données, d'analyse statistique et de cadrage produit autour des prix des carburants en France (S1 2026 et flux temps réel).

## Arborescence du dépôt

```text
CarbuSmart/
├── sql/                          # Scripts SQL PostgreSQL (modèle 3NF, chargement, contrôles, analyses)
│   ├── 01_init_db_and_roles.sql  # Création des rôles et de la base datacarbu (UTF8)
│   ├── 02_create_schema.sql      # Création du schéma relationnel 3NF
│   ├── 03_load_data.sql          # Chargement des données normalisées
│   ├── 04_verifications.sql      # Contrôles d'intégrité et volumétrie
│   └── 05_requetes_analyse.sql   # Requêtes analytiques (15 requêtes métier)
├── etl/                          # Pipeline ETL Python idempotent (XML / CSV -> PostgreSQL)
│   ├── etl_chargement_xml.py
│   └── requirements.txt
├── notebooks/                    # Notebooks d'exploration, statistiques et synthèse (Étape 2)
│   ├── 01_exploration_apis.ipynb
│   ├── 02_analyses_statistiques.ipynb
│   └── 03_synthese_4_analyses.ipynb
├── docs/                         # Dictionnaire de données, schéma, livrables PDF et cadrage BMAD
│   ├── dico_donnees.xlsx
│   ├── 2_2_schema_122026.pdf
│   ├── 2_4_requetes_122026.pdf
│   ├── 2_5_python_statistiques_122026.pdf
│   ├── 2_6_veille_methodes_122026.pdf
│   ├── 2_7_brief_prd_bmad_122026.pdf
│   ├── brief-datacarbu.md
│   ├── prd-datacarbu.md
│   └── trace-cadrage-bmad.md
├── _bmad/                        # Configuration et skills BMAD du workspace
├── .env.example                  # Modèle de variables d'environnement PostgreSQL
├── .gitignore
└── README.md
```

## Prérequis et configuration

1. **Variables d'environnement :**
   Copier `.env.example` vers `.env` et renseigner `PGPASSWORD` (sans jamais commiter `.env`) :
   ```bash
   cp .env.example .env
   ```
   Exporter les variables dans votre shell avant d'exécuter les scripts Python ou Jupyter :
   ```powershell
   $env:PGHOST="localhost"
   $env:PGPORT="5432"
   $env:PGDATABASE="datacarbu"
   $env:PGUSER="admin_datacarbu"
   $env:PGPASSWORD="votre_mot_de_passe"
   ```

2. **Dépendances Python :**
   ```bash
   pip install -r etl/requirements.txt
   ```

## Lancement de la base PostgreSQL et des scripts

1. **Initialiser les rôles et la base :**
   Remplacer au préalable les placeholders `CHANGE_ME_ADMIN_PASSWORD` et `CHANGE_ME_READER_PASSWORD` dans `sql/01_init_db_and_roles.sql`, puis exécuter :
   ```bash
   psql -U postgres -f sql/01_init_db_and_roles.sql
   psql -U admin_datacarbu -d datacarbu -f sql/02_create_schema.sql
   psql -U admin_datacarbu -d datacarbu -f sql/03_load_data.sql
   psql -U admin_datacarbu -d datacarbu -f sql/04_verifications.sql
   psql -U reader_datacarbu -d datacarbu -f sql/05_requetes_analyse.sql
   ```

2. **Exécuter le pipeline ETL Python :**
   ```bash
   python etl/etl_chargement_xml.py
   ```

3. **Lancer les notebooks d'analyse :**
   ```bash
   jupyter notebook notebooks/
   ```
