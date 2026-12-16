# Livrables CarbuSmart / DATACarbu

Index de tous les livrables du projet (Master 1 DASI, client Routalis). Les fichiers de ce dossier sont des exports. Les versions de travail vivantes sont aux liens indiqués (accès à demander à Hichem).

## 1. Cadrage et données (déjà dans le dépôt)
| Livrable | Emplacement |
|---|---|
| Brief projet | [`docs/brief-datacarbu.md`](../brief-datacarbu.md) |
| PRD (BMAD) | [`docs/prd-datacarbu.md`](../prd-datacarbu.md) |
| Trace du cadrage BMAD | [`docs/trace-cadrage-bmad.md`](../trace-cadrage-bmad.md), dossier [`_bmad/`](../../_bmad) |
| Feuille de route, epics, user stories, risques | [`docs/feuille-de-route.md`](../feuille-de-route.md) |
| Dictionnaire de données | [`docs/dico_donnees.xlsx`](../dico_donnees.xlsx) |
| Schéma, requêtes, statistiques Python, veille, brief/PRD (PDF de rendu) | [`docs/2_2_schema_122026.pdf`](../2_2_schema_122026.pdf) … [`docs/2_7_brief_prd_bmad_122026.pdf`](../2_7_brief_prd_bmad_122026.pdf) |
| MLD de la base des prix | [`07-base-de-donnees/mld-prix-carburants.pdf`](07-base-de-donnees/mld-prix-carburants.pdf) |
| Scripts PostgreSQL (3NF, rôles, migrations) | [`sql/`](../../sql) |
| Notebooks d'analyse | [`notebooks/`](../../notebooks) |

## 2. Conception des interfaces
| Livrable | Fichier | Version vivante |
|---|---|---|
| Démarche de conception des interfaces | [`01-conception-ux/demarche-conception-interfaces.pdf`](01-conception-ux/demarche-conception-interfaces.pdf) | https://claude.ai/artifact/GpN4Sq1K7EX3f6Et77qh1h |
| Brief UX/UI de la refonte (charte 2026) | [`01-conception-ux/brief-ux-ui.txt`](01-conception-ux/brief-ux-ui.txt) | — |
| Design system CarbuSmart (couleurs, typo, composants, règles RGAA) | [`03-design-system/`](03-design-system) | https://claude.ai/artifact/C6po8mRi92y63YsSFE2Kc9 |
| Maquettes : pages publiques et authentification (12 écrans) | [`04-maquettes/pages-publiques/`](04-maquettes/pages-publiques) | https://claude.ai/artifact/XmwyupsnSTyUbhS1AyU29z |
| Maquettes : espaces conducteur, flotte, compte, admin (53 écrans, prototype cliquable, ordinateur/tablette/mobile) | [`04-maquettes/espaces/`](04-maquettes/espaces) | https://claude.ai/artifact/CcMWtNjiEXkx1xtCRJHRxA |

Les planches sont des captures des canevas. Les données affichées sont fictives (marquées « démo »).

## 3. Architecture et déploiement
| Livrable | Emplacement |
|---|---|
| Schéma d'architecture du dispositif (13 flux, un seul point d'entrée) | [`02-architecture/schema-architecture.pdf`](02-architecture/schema-architecture.pdf) · https://claude.ai/artifact/X6NpV9dFtKe8UUmGrMweTB |
| Documentation technique (architecture, base, collecte, agents, API, Keycloak, Coolify) | [`docs/documentation-technique.md`](../documentation-technique.md) |
| Guide utilisateur | [`docs/guide-utilisateur.md`](../guide-utilisateur.md) |

## 4. Réalisation
| Livrable | Emplacement |
|---|---|
| Collecte automatisée et prévision quotidienne (Python, tests) | [`etl/`](../../etl) |
| Agents IA Mastra (superviseur + 3 agents, validation humaine, évaluation 20 questions) | [`agents/`](../../agents) |
| API REST NestJS + interface React (charte 2026), realm Keycloak | [`plateforme/`](../../plateforme) · captures : [`05-plateforme-codee/`](05-plateforme-codee) |
| Premier prototype du site (ancienne charte), déployé sur Coolify | branche `site-web` · https://carbusmart.carbulis.duckdns.org · captures : [`06-prototype-site/`](06-prototype-site) |

## Reste à faire
- Déploiement Coolify de la plateforme complète (fichier Docker Compose avec secrets générés par Coolify ; la clé Mistral est à ajouter par l'équipe).
- Coder les écrans des maquettes qui ne le sont pas encore : portefeuille et recommandations (gestionnaire de compte), espaces admin, profils.
- Ouvrir la demande de fusion de la branche `feat/e05-collecte-agents-plateforme`.
