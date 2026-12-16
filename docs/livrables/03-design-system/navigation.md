# Navigation et rôles

La navigation s'adapte au rôle Keycloak de l'utilisateur. Le backend applique les mêmes règles : l'interface ne montre jamais une fonction non autorisée, et l'API la refuse si on l'appelle quand même.

## Rôles

| Rôle | Espace | Périmètre de données |
|---|---|---|
| Conducteur | Espace conducteur | Stations et prix publics, ses propres recherches |
| Gestionnaire de flotte | Espace flotte | Données de **son** entreprise uniquement |
| Gestionnaire de compte | Espace compte | Les entreprises de son portefeuille |
| Administrateur métier | CarbuSmart Admin | Utilisateurs, entreprises, actions à valider, rapports |
| Administrateur technique | CarbuSmart Admin | Données carburant, collecte, agents IA, workflows, journaux, paramètres |

Un utilisateur ne choisit jamais son rôle : la demande d'accès est examinée par Routalis, qui attribue le rôle et l'entreprise.

## Menus par espace

**Conducteur** — Tableau de bord · Recherche de stations · Carte des stations · Comparaison des prix · Disponibilité des carburants · Assistant IA · Historique des recherches · Mon profil.
Mobile : barre inférieure Accueil · Stations · Carte · Assistant · Profil (les autres entrées dans Profil > Plus).

**Gestionnaire de flotte** — Tableau de bord · Analyse des prix · Comparaison géographique · Historique des prix · Prévisions · Simulateur d'économies · Rapports · Assistant IA · *Compte :* Mon entreprise · Mon profil.

**Gestionnaire de compte** — Tableau de bord · Portefeuille clients · Recherche de stations · Comparaison des prix · Analyse et historique · Simulateur d'économies · Recommandations et rapports · Assistant IA · Mon profil. Un sélecteur « Client » en haut du menu fixe le contexte des analyses.

**CarbuSmart Admin** — Tableau de bord général · *Accès :* Utilisateurs · Entreprises · Rôles et permissions · *Données :* Données carburant · Collecte et synchronisation · *IA :* Agents IA · Workflows · Actions à valider · *Suivi :* Rapports et journaux · Paramètres. Les entrées « Données » et « IA » ne sont visibles que de l'administrateur technique, « Accès » de l'administrateur métier ; les deux voient le tableau de bord et les actions à valider.

## Structure d'un écran

En-tête de page : fil d'Ariane (à partir du 2e niveau), titre `h1`, phrase de contexte, date des données à droite, action principale. Puis filtres (une rangée), indicateurs, contenu. Le bouton Retour ramène toujours à la liste d'origine avec ses filtres.

## Parcours type

- **Conducteur** : connexion → tableau de bord (stations proches, carburant mémorisé) → recherche (ville, carburant, rayon) → résultats triés par prix ou distance → fiche station → itinéraire.
- **Gestionnaire de flotte** : connexion → tableau de bord (indicateurs de sa flotte) → analyse / prévisions → simulateur → rapport hebdomadaire reçu.
- **Gestionnaire de compte** : connexion → portefeuille → fiche client → analyse → préparation d'une recommandation → prévisualisation → envoi après validation.
- **Administrateur** : connexion → tableau de bord général (alertes de collecte, actions en attente) → traitement → journal.

## États d'accès

Autorisé · Non autorisé (page « Accès non autorisé » avec retour au tableau de bord) · Compte en attente (après demande d'accès : page d'attente, aucune donnée) · Compte désactivé (connexion refusée avec un message et le contact Routalis).
