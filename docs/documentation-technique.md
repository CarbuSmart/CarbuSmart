# CarbuSmart — Documentation technique

Dispositif DATACarbu pour Routalis : collecte automatisée des prix, prévision, agents IA Mastra, API REST et plateforme web. Tout tourne dans Coolify sur le VPS OVHcloud (151.80.143.204).

## 1. Architecture et exposition

| Ressource Coolify | Dossier | Image | Exposée sur Internet |
|---|---|---|---|
| `carbusmart-postgres` (PG 16, volume persistant) | `sql/` | postgres:16 | **Non** (127.0.0.1:5432, accès par tunnel SSH) |
| `carbusmart-collecte` (worker + tâches planifiées) | `etl/` | `etl/Dockerfile` | **Non** |
| `carbusmart-agents` (serveur Mastra, sans Studio) | `agents/` | `agents/Dockerfile` | **Non** (réseau interne, port 4111) |
| `carbusmart-plateforme` (API NestJS + interface React) | `plateforme/` | `plateforme/Dockerfile` | **Oui** : https://carbusmart.carbulis.duckdns.org (Traefik, HTTPS) |
| `keycloak` (service Coolify) | `plateforme/keycloak/` | quay.io/keycloak | **Oui** : https://auth.carbulis.duckdns.org (page de connexion seulement) |

Flux : API open data → collecte → PostgreSQL ; prévision quotidienne → `prevision_prix` ; navigateur → API (jeton Keycloak) → PostgreSQL (rôle `app_datacarbu`) ou → Mastra (jeton de service) → PostgreSQL (rôle `reader_datacarbu`, lecture seule) et Mistral Small (UE). L'interface ne se connecte jamais à la base ni à Mastra.

## 2. Base de données
- Schéma 3NF de l'étape 1 (14 tables) + migration `sql/06_collecte_prevision_plateforme.sql`, **rejouable** : `journal_collecte`, `station_inconnue`, `prevision_prix`, `entreprise`, `flotte`, `alerte_client`, vues `v_station`, `v_dernier_prix` (prix > 0 et ≤ 5 €/L uniquement), `v_rupture_en_cours`, schéma `mastra`.
- Rôles (créés sans mot de passe par la migration ; les définir ensuite avec `ALTER ROLE … PASSWORD` en session psql, jamais dans Git) :
  - `app_datacarbu` : API (SELECT, INSERT sur `alerte_client`, INSERT/UPDATE sur `flotte`) ;
  - `reader_datacarbu` : agents, `default_transaction_read_only = on`, `statement_timeout = 5s` ;
  - `mastra_datacarbu` : propriétaire du schéma `mastra` (mémoire, exécutions, traces, coûts).
- Les prix aberrants restent en base mais sont exclus de tous les calculs et affichages.

## 3. Collecte automatisée (`etl/`)
- `collecte_api.py` : télécharge le flux instantané v2 (data.economie.gouv.fr), 3 tentatives avec attente croissante (5, 10, 20 s), verrou consultatif (deux passages ne se chevauchent jamais).
- **Idempotent** : un prix n'est inséré que s'il a changé et qu'il est plus récent ; rejouer un passage n'ajoute rien. Les ruptures sont ouvertes/fermées, les nouvelles stations créées ; une station dont la commune est introuvable va dans `station_inconnue` sans bloquer le reste. Une station en erreur est isolée dans sa propre transaction.
- Chaque passage écrit une ligne dans `journal_collecte` (statut SUCCES, PARTIEL, ECHEC, IGNOREE, compteurs, durée, erreur).
- `prevision_quotidienne.py` : par département et carburant, compare la référence naïve et une régression Ridge sur 7 jours (MAE sur 14 jours de test), écrit les deux modèles et marque `modele_retenu`. Rejouable pour un même jour.
- Tâches planifiées Coolify (ressource `carbusmart-collecte`) : `*/30 * * * *` → `python collecte_api.py` ; `15 5 * * *` → `python prevision_quotidienne.py`.
- Tests : `cd etl && pytest` (11 tests, dont un échantillon réel de l'API).

## 4. Agents IA (`agents/`, Mastra)
- **7 outils typés (Zod)** : `requete-sql` (SELECT seul, tables client interdites, 200 lignes max, transaction READ ONLY), `prix-temps-reel`, `geocoder-adresse`, `stations-proches`, `lire-previsions`, `lire-flotte` (entreprise du contexte, jamais du modèle), `preparer-alerte` (**`requireApproval`** : ne s'exécute qu'après validation humaine).
- **5 agents** : `agentStations`, `agentAnalyse`, `agentAccompagnement`, **`superviseur`** (délègue aux trois), `agentUnique` (tous les outils, pour la comparaison). Instructions communes : français, aucun chiffre inventé, aucun nom transmis, aucune écriture. Mémoire PostgreSQL (`schema mastra`, 20 derniers messages par fil).
- **2 workflows** :
  - `rapportHebdo` : indicateurs SQL → anomalies par région **en parallèle** (13 régions, 4 à la fois) → commentaire rédigé par l'agent → **pause de validation humaine** (suspend / resume, contenu modifiable) ;
  - `surveillanceCollecte` : lecture du journal → si anomalie, note d'incident rédigée par l'agent d'analyse puis validation humaine.
- **Garde-fous** : aucune écriture ni envoi sans validation ; `maxSteps` par agent (5 à 8) ; chaque appel d'outil tracé dans `mastra.journal_outil` (utilisateur, entrée, statut, durée, erreur) ; chaque appel au modèle tracé dans `mastra.cout_appel` (jetons, coût €).
- **Serveur** : routes `/carbusmart/chat`, `/carbusmart/validations`, `/carbusmart/validations/decision`, `/carbusmart/workflows/:id/demarrer`, `/carbusmart/sante` ; authentification par `MASTRA_API_TOKEN` ; serveur MCP `carbusmart-outils` (outils en lecture seule) sur `/api/mcp/carbusmart-outils/mcp`. Build sans Studio ; aucun domaine dans Coolify.
- **Évaluation** : `npm run eval` (20 questions, bonnes réponses calculées en SQL au moment du test) compare agent unique et superviseur : réponse juste, bons outils, temps, jetons, coût → `eval/resultats.md` et `.csv`. Nécessite `MISTRAL_API_KEY`.
- Tests : `npm test` (outils, cloisonnement, workflows avec modèle simulé et vraie base).

## 5. API REST (`plateforme/api`, NestJS)
Toutes les routes sous `/api`, protégées par jeton Keycloak sauf `/sante` et `/config`.

| Méthode | Route | Rôles | Rôle métier |
|---|---|---|---|
| GET | `/stations?adresse=…` ou `lat,lon` `&rayon&carburant&autoroute=exclure` | tous | stations du rayon, la moins chère (ouverte, sans rupture, prix < 7 j), raisons d'exclusion |
| GET | `/stations/carte?carburant=` | tous | points de la carte de France (cache 10 min) |
| GET | `/stations/:id` | tous | prix et date par carburant, ruptures, horaires, services |
| GET | `/prix/historique?departement&carburant&jours` | tous | prix moyen journalier |
| GET | `/previsions?departement&carburant` | tous | J+1 à J+7, bornes, MAE du modèle retenu et de la référence naïve |
| POST | `/simulateur` | tous | économie pour N véhicules (écart autoroute/route mesuré) |
| GET | `/flotte` | gestionnaire, chargé de clientèle | flotte et alertes reçues de **son** entreprise |
| POST | `/assistant/chat` | tous | superviseur Mastra |
| GET / POST | `/validations`, `/validations/decision` | gestionnaire, chargé de clientèle | écran de validation ; seule écriture : `alerte_client` après approbation |
| POST | `/workflows/rapport-hebdo` | chargé de clientèle | lance le rapport d'un client |

Cloisonnement : `entreprise_id` vient du jeton (attribut Keycloak modifiable par un administrateur seulement) ; seul le rôle `charge_clientele` peut cibler une autre entreprise. Entrées validées par Zod (400 sinon). Tests : `npm test` (14 tests : accès, cloisonnement, recherche, simulateur, validation humaine).

## 6. Gestion des accès (Keycloak)
1. Coolify → New resource → Service → **Keycloak**, domaine `https://auth.carbulis.duckdns.org`. Mot de passe administrateur saisi par vous.
2. Importer `plateforme/keycloak/realm-carbusmart.json` (Create realm → Browse). Inscription désactivée, mot de passe 12 caractères, protection force brute, client public `carbusmart-web` en PKCE.
3. Créer chaque utilisateur pilote, lui donner un rôle (`conducteur`, `gestionnaire`, `charge_clientele`) et l'attribut `entreprise_id`, puis « Credentials → mot de passe temporaire ».

## 7. Déploiement Coolify (variables, jamais dans Git)
- `carbusmart-collecte` : `DATABASE_URL` (rôle admin ETL).
- `carbusmart-agents` : `MISTRAL_API_KEY`, `READER_DATABASE_URL`, `MASTRA_DATABASE_URL`, `MASTRA_API_TOKEN` (voir `agents/.env.example`). Nom de conteneur réseau : `carbusmart-agents`.
- `carbusmart-plateforme` : `APP_DATABASE_URL`, `KEYCLOAK_ISSUER`, `KEYCLOAK_PUBLIC_URL`, `MASTRA_URL`, `MASTRA_API_TOKEN` (voir `plateforme/.env.example`). Port 3000.
- Ordre : migration 06 → collecte (premier passage manuel) → prévision → agents → Keycloak → plateforme. Branches `feat/…` → PR → préproduction → `main`.

## 8. Écarts par rapport aux maquettes de Léa (justifiés)
| Écart | Raison |
|---|---|
| Écran « Espace pro » renommé **Actions à valider** et ouvert aux gestionnaires | Le Must have demande un écran de validation des actions proposées par les agents, y compris pour le client ; le chargé de clientèle y garde la liste des entreprises et le lancement du rapport. |
| Bouton **Utiliser ma position** ajouté à la recherche | Exigence « autour de sa position ou d'une adresse ». |
| Mini-carte du rayon sous la station la moins chère | Exigence « carte des stations autour de sa position » ; la liste reste l'équivalent textuel (RGAA 1.3). |
| Prévision avec bande de marge d'erreur et tableau dépliable | Honnêteté sur l'incertitude et alternative textuelle au graphique (RGAA 1.3). |
| Comparaison des départements et Should have (alertes automatiques, export) non développés | Hors Must have demandé pour le pilote. |
| Carte sans fond de plan externe (contours des départements) | Aucune requête vers un service tiers, pas de bandeau cookies. |
| Pied de menu « Connecté : … / Se déconnecter » | Gestion des accès Keycloak. |

### Charte 2026 (design system « CarbuSmart »)
L'interface applique la nouvelle charte du design system CarbuSmart (maquettes Claude Design, décembre 2026) : thème clair uniquement, police Inter, couleur d'accent #C2410C, rayons de 4, 6 et 8 px, pas de bordure décorative, menu latéral clair avec barre d'accent sur l'entrée active, barre de navigation en bas sur mobile (sous 860 px). Les jetons sont définis en tête de `plateforme/web/src/styles.css`. La palette de la carte va de l'orange foncé (moins cher) au gris (plus cher). Les écrans prévus par les maquettes mais pas encore codés (portefeuille, recommandations, administration, profils) restent à développer.

## 9. Exploitation
- Santé : `GET /api/sante` (plateforme), `/carbusmart/sante` (agents, réseau interne).
- Suivi : `SELECT * FROM journal_collecte ORDER BY debut DESC LIMIT 20;` ; coût IA : `SELECT date_trunc('day', appele_le), sum(cout_eur) FROM mastra.cout_appel GROUP BY 1;`
- Sauvegarde quotidienne PostgreSQL (03:00) vers S3 et test de restauration : voir la procédure de migration.
