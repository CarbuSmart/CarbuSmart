# CarbuSmart — design system

CarbuSmart est la plateforme professionnelle de Routalis pour trouver une station-service, comparer les prix des carburants, suivre leur évolution, anticiper les variations et estimer des économies. Elle sert trois métiers (conducteur, gestionnaire de flotte, gestionnaire de compte Routalis) et une interface distincte, **CarbuSmart Admin**, réservée aux administrateurs.

Ce système est la référence commune du prototype et du développement frontend (React). Il remplace la charte du premier prototype (police Atkinson, boutons très arrondis, menu sombre).

## Principes

1. **Le prix et sa date vont ensemble.** Un prix n'est jamais affiché sans sa date de mise à jour ; un prix de plus de 7 jours est marqué « Ancien ».
2. **Clair, sobre, lisible.** Thème clair uniquement. Fond blanc ou gris très clair, couleur réservée à l'action principale, aux statuts et aux graphiques.
3. **Organiser par l'espace, pas par les contours.** Les zones se distinguent par leur fond (`canvas` derrière, `surface` devant, `subtle` pour les groupes) et des filets discrets (`line`), jamais par une bordure autour de chaque carte.
4. **Chaque rôle voit son métier.** Menus et tableaux de bord sont construits pour un profil ; ce que l'utilisateur ne peut pas ouvrir n'est pas affiché.
5. **Une estimation reste une estimation.** Prévisions et économies sont toujours présentées avec leur marge ou la mention « estimation, non réalisée ».
6. **Rien ne part sans un humain.** Toute action préparée par un agent IA vers un client attend une validation explicite (`ApprovalCard`).

## Voix et contenu

- Français, phrases courtes, vocabulaire du métier : « station », « carburant », « rayon », « plein », « flotte ».
- Libellés de boutons : un verbe à l'infinitif, majuscule initiale seule (« Rechercher », « Accepter et envoyer »).
- Chiffres à la française : virgule décimale, espace fine pour les milliers. Prix au millième : `1,616 €/L`. Écarts en centimes : `+5,6 c€`.
- Dates : « 29 janv. 07:46 » dans les listes, « samedi 31 janvier 2026, 14:20 » dans les en-têtes.
- Les erreurs disent ce qui se passe et quoi faire (« Le service ne répond pas. Réessayez dans quelques instants. »).
- Pas d'emoji, pas de point d'exclamation, pas de superlatifs commerciaux.
- **Données de démonstration** : toute donnée fictive (entreprises, personnes, prix d'exemple) est signalée « (démo) » ou par la mention « Données de démonstration ». Les entreprises d'exemple sont *Transports Azur (démo)* et *Méditerranée Express (démo)*.

## Fondations visuelles

**Couleurs.** Un seul thème clair. `canvas` (#F6F6F4) est le fond de l'application et du menu latéral ; `surface` (#FFFFFF) porte le contenu ; `subtle` sert aux champs, aux groupes de filtres et aux survols ; `line` sépare. L'orange `brand` (#C2410C) est la couleur de CarbuSmart : action principale, élément de menu actif, prix le plus bas. Il reste rare : un seul bouton principal par écran. Les statuts (`success`, `warning`, `danger`, `info`) ont chacun un fond `-soft` pour les badges et bandeaux. Les graphiques utilisent `data-1` (prix observé, presque noir), `brand-chart` (prévision) et `data-band` (marge d'erreur), puis `data-2` et `data-3` pour comparer des zones.

**Typographie.** Inter (Google Fonts), repli Segoe UI / Roboto / Arial. Échelle : `display` 32 px pour l'accueil public, `h1` 24 px pour un titre de page, `h2` 18 px, `h3` 15 px, `body` 14 px, `label` 13 px, `caption` 12 px. Les chiffres (`data-lg`, `data-md`, tableaux) sont en chiffres tabulaires pour s'aligner.

**Espacements.** Pas de 4 px : `space-1` 4, `space-2` 8, `space-3` 12, `space-4` 16, `space-6` 24, `space-8` 32, `space-12` 48. Marge de page : 32 px sur ordinateur, 24 px sur tablette, 16 px sur mobile. Écart entre panneaux : 24 px.

**Formes.** Arrondis faibles : 4 px (badges, puces), 6 px (boutons, champs, panneaux), 8 px (modales). Aucun gros arrondi, aucun dégradé. Une seule ombre, `shadow-overlay`, pour ce qui flotte au-dessus de la page (modale, menu déroulant, notification). Le seul contour est celui des champs de saisie (`control-border`), parce qu'il signale où écrire.

**Mise en page.** Ordinateur : menu latéral de 248 px, contenu sur grille de 12 colonnes, largeur utile maximale 1 280 px. Tablette (768–1 199 px) : menu replié en icônes, indicateurs sur 2 colonnes. Mobile (< 768 px) : barre de navigation inférieure pour le conducteur, menu plein écran pour les autres rôles, tableaux transformés en fiches, aucun défilement horizontal de la page.

## Iconographie

44 pictogrammes au trait dessinés pour CarbuSmart (groupe d'assets *Icons*, composant `Icon`) : grille 24 px, trait 1,75, extrémités arrondies, couleur du texte. Une icône par entrée de menu, toujours accompagnée de son libellé (sauf boutons icônes, qui gardent un nom accessible). Pas d'illustration décorative : les seules images sont la carte des stations et les graphiques.

## Accessibilité (RGAA 4.1)

- Contraste ≥ 4,5:1 pour le texte (chaque token le précise), 3:1 pour les contours de champs, icônes et anneau de focus.
- Focus clavier visible partout : anneau `focus` de 2 px décalé de 2 px.
- La couleur n'est jamais la seule information : chaque statut a un texte ; la prévision est en pointillés en plus d'être orange.
- Chaque graphique a un libellé qui résume la tendance et un tableau de valeurs à côté ; la carte a toujours la liste des stations comme équivalent.
- Cibles tactiles ≥ 40 px (48 px dans la barre mobile).

## Utiliser ce système

Composants React dans `components/bundle.js` (`window.CarbuSmart`), styles dans `components/bundle.css`, types dans `components/index.d.ts`. Chaque composant a ses règles d'usage. Les sections **Navigation et rôles** et **Identité et moodboard** complètent ce livre de marque ; les écrans des cinq espaces sont conçus à partir d'ici.
