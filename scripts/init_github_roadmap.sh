#!/usr/bin/env bash
# ==============================================================================
# init_github_roadmap.sh
# Initialise les 4 labels d'Epics (E01-E04), les 4 Milestones (M1-M4) et les
# 13 Issues (US-1.1 à US-4.4) dans le dépôt GitHub xAkendi/CarbuSmart via `gh`.
#
# Prérequis :
#   - GitHub CLI (`gh`) installée et authentifiée (`gh auth login`)
#   - Droits d'écriture sur xAkendi/CarbuSmart
# Usage :
#   bash scripts/init_github_roadmap.sh
# ==============================================================================

set -euo pipefail

REPO="${GITHUB_REPO:-xAkendi/CarbuSmart}"

if ! command -v gh >/dev/null 2>&1; then
  echo "Erreur : la CLI GitHub (gh) n'est pas installée." >&2
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "Erreur : authentifiez-vous d'abord avec 'gh auth login'." >&2
  exit 1
fi

echo "=== Initialisation de la feuille de route sur $REPO ==="

# ------------------------------------------------------------------------------
# 1. Création des 4 labels d'Epics (idempotent via --force)
# ------------------------------------------------------------------------------
echo "[1/3] Création des labels d'Epics (E01 à E04)..."
gh label create "E01" --repo "$REPO" --color "1D76DB" --description "Epic 1 : Collecte automatisée (30 min) & Prévisions J+7" --force
gh label create "E02" --repo "$REPO" --color "0E8A16" --description "Epic 2 : Parcours Conducteur (< 10 s), API REST & RGAA" --force
gh label create "E03" --repo "$REPO" --color "FBCA04" --description "Epic 3 : Cockpit Gestionnaire, Keycloak & Simulateur Flotte" --force
gh label create "E04" --repo "$REPO" --color "D93F0B" --description "Epic 4 : Agents Mastra, HITL, Audit OWASP & Démo Pilote" --force

# ------------------------------------------------------------------------------
# 2. Création des 4 Milestones (idempotent)
# ------------------------------------------------------------------------------
echo "[2/3] Création des 4 Milestones..."

ensure_milestone() {
  local title="$1"
  local description="$2"
  local existing
  existing=$(gh api "repos/$REPO/milestones?state=all&per_page=100" --jq ".[] | select(.title == \"$title\") | .number" || true)
  if [ -n "$existing" ]; then
    echo "  - Milestone déjà existant : $title (#$existing)"
  else
    gh api "repos/$REPO/milestones" -f title="$title" -f description="$description" >/dev/null
    echo "  - Milestone créé : $title"
  fi
}

M1="M1 - Gate Collecte & Data (Sprint 1)"
M2="M2 - Gate Parcours Conducteur (Sprint 2)"
M3="M3 - Gate Cockpit & Sécurité (Sprint 3)"
M4="M4 - Gate IA, OWASP & Démo Pilote (Sprint 4)"

ensure_milestone "$M1" "Sprint 1 : Migration BDD, ETL temps réel 30 min et prévisions J+7 avec MAE."
ensure_milestone "$M2" "Sprint 2 : API REST NestJS, recherche conducteur < 10 s et conformité RGAA 4.1."
ensure_milestone "$M3" "Sprint 3 : Auth Keycloak cloisonnée entreprise_id, historique/J+7 et simulateur flotte."
ensure_milestone "$M4" "Sprint 4 : Agents Mastra (20/20), HITL, audit OWASP et démo aux 5 clients pilotes."

# ------------------------------------------------------------------------------
# 3. Création des 13 User Stories / Issues (US-1.1 à US-4.4)
# ------------------------------------------------------------------------------
echo "[3/3] Création des 13 Issues..."

create_us_issue() {
  local us_id="$1"
  local title="$2"
  local label="$3"
  local milestone="$4"
  local body="$5"

  local full_title="[$us_id] $title"
  local existing
  existing=$(gh issue list --repo "$REPO" --state all --search "[$us_id] in:title" --json title --jq ".[] | select(.title | startswith(\"[$us_id]\")) | .title" || true)

  if [ -n "$existing" ]; then
    echo "  - Issue déjà existante : $full_title"
  else
    gh issue create \
      --repo "$REPO" \
      --title "$full_title" \
      --body "$body" \
      --label "$label" \
      --milestone "$milestone" >/dev/null
    echo "  - Issue créée : $full_title"
  fi
}

# --- E01 (Sprint 1) ---
create_us_issue "US-1.1" "Migration BDD (tables collecte, prevision_prix, comptes)" "E01" "$M1" \
"**Epic :** E01 — Collecte & Prévisions J+7
**Dépendances :** Socle SQL \`02_create_schema.sql\`

### Critères d'acceptation
- [ ] Script de migration idempotent exécutable sur PostgreSQL 16+.
- [ ] Tables \`collecte\`, \`prevision_prix\`, \`compte_client\` et \`flotte\` créées avec clés étrangères et index.
- [ ] Rôles \`admin_datacarbu\` (écriture) et \`reader_datacarbu\` (lecture seule) maintenus."

create_us_issue "US-1.2" "Worker ETL temps réel toutes les 30 min" "E01" "$M1" \
"**Epic :** E01 — Collecte & Prévisions J+7
**Dépendances :** US-1.1

### Critères d'acceptation
- [ ] 48 exécutions/jour planifiées depuis \`data.economie.gouv.fr\` v2 avec journalisation dans \`collecte\`.
- [ ] Taux de succès >= 98 % sur 14 jours (OKR-3).
- [ ] Conservation en base des prix aberrants (<= 0 ou > 5 €/L) pour audit (INV-7) sans bloquer l'ETL."

create_us_issue "US-1.3" "Calcul des prévisions J+7 et exposition MAE" "E01" "$M1" \
"**Epic :** E01 — Collecte & Prévisions J+7
**Dépendances :** US-1.1, US-1.2

### Critères d'acceptation
- [ ] Table \`prevision_prix\` rafraîchie après collecte par département et carburant.
- [ ] Calcul et stockage de la métrique \`MAE\` comparée à la référence naïve (0,0488 €/L Gazole).
- [ ] Aucune prévision publiée sans sa \`MAE\` mesurée."

# --- E02 (Sprint 2) ---
create_us_issue "US-2.1" "Socle API REST NestJS & filtres métier" "E02" "$M2" \
"**Epic :** E02 — Parcours Conducteur
**Dépendances :** US-1.1, US-1.2

### Critères d'acceptation
- [ ] Passage obligatoire par l'API REST (INV-1, zéro SQL direct depuis le front).
- [ ] Exclusion systématique des prix <= 0 ou > 5 €/L (INV-6).
- [ ] Filtres fonctionnels : \`rupture_fin IS NULL\`, horaires / \`Automate CB 24/24\`, évitement autoroute, tri prix croissant."

create_us_issue "US-2.2" "Interface Web Conducteur (Mobile & PC < 10 s)" "E02" "$M2" \
"**Epic :** E02 — Parcours Conducteur
**Dépendances :** US-2.1

### Critères d'acceptation
- [ ] Temps de recherche bout en bout < 10 s (P95, OKR-1) sur mobile et PC.
- [ ] Saisie commune/CP ou géolocalisation, choix du carburant et option hors autoroute.
- [ ] Affichage de l'horodatage du dernier relevé valide (\`collecte\`)."

create_us_issue "US-2.3" "Conformité accessibilité RGAA 4.1" "E02" "$M2" \
"**Epic :** E02 — Parcours Conducteur
**Dépendances :** US-2.2

### Critères d'acceptation
- [ ] 100 % des critères critiques A/AA validés sans blocage clavier/contraste (OKR-2, INV-8).
- [ ] Contrastes élevés pour lecture en plein soleil en < 10 s, respect strict des maquettes Figma.
- [ ] Revue ergonomie/RGAA validée avant ouverture pilote."

# --- E03 (Sprint 3) ---
create_us_issue "US-3.1" "Authentification Keycloak & cloisonnement entreprise_id" "E03" "$M3" \
"**Epic :** E03 — Cockpit Gestionnaire & Keycloak
**Dépendances :** US-2.1

### Critères d'acceptation
- [ ] Intégration Keycloak avec provisionnement des 5 clients pilotes.
- [ ] Cloisonnement strict par \`entreprise_id\` sur chaque requête API (INV-5).
- [ ] Tests d'isolation cross-tenant passants (0 fuite inter-clients)."

create_us_issue "US-3.2" "Cockpit historique tarifaire & prévisions J+7" "E03" "$M3" \
"**Epic :** E03 — Cockpit Gestionnaire & Keycloak
**Dépendances :** US-1.3, US-3.1

### Critères d'acceptation
- [ ] Graphiques historiques par carburant/département et affichage des prévisions \`prevision_prix\`.
- [ ] Mention explicite de la \`MAE\` sur chaque courbe prédictive.
- [ ] Conformité RGAA 4.1 des composants graphiques."

create_us_issue "US-3.3" "Simulateur d'économies annuelles flotte" "E03" "$M3" \
"**Epic :** E03 — Cockpit Gestionnaire & Keycloak
**Dépendances :** US-3.1, US-3.2

### Critères d'acceptation
- [ ] Paramétrage taille de flotte, volume annuel et part autoroute.
- [ ] Calcul basé sur les écarts réels en base (ex. 0,129 €/L route vs autoroute).
- [ ] Restitution claire pour les 5 clients pilotes (OKR-6)."

# --- E04 (Sprint 4) ---
create_us_issue "US-4.1" "Agents IA Mastra en lecture seule (reader_datacarbu)" "E04" "$M4" \
"**Epic :** E04 — Agents Mastra & Recette
**Dépendances :** US-1.2, US-2.1

### Critères d'acceptation
- [ ] Connexion SQL exclusive via \`reader_datacarbu\` (INV-2).
- [ ] Validation \`Zod\` sur 100 % des outils Mastra.
- [ ] Hébergement Mistral Small (UE) avec zéro donnée nominative transmise (RGPD)."

create_us_issue "US-4.2" "File de validation humaine (HITL) & Studio privé" "E04" "$M4" \
"**Epic :** E04 — Agents Mastra & Recette
**Dépendances :** US-4.1, US-3.1

### Critères d'acceptation
- [ ] Blocage technique de tout envoi d'alerte ou rapport sans approbation humaine explicite (INV-3).
- [ ] Mastra Studio inaccessible au réseau public et aux clients (INV-4).
- [ ] Journalisation des décisions (approuvé / rejeté)."

create_us_issue "US-4.3" "Recette automatisée des 20 questions IA" "E04" "$M4" \
"**Epic :** E04 — Agents Mastra & Recette
**Dépendances :** US-4.1, US-4.2

### Critères d'acceptation
- [ ] Score 20/20 sans erreur critique : SQL invalide, fuite cross-client ou hallucination chiffrée (OKR-4).
- [ ] Exécution automatisée et reproductible."

create_us_issue "US-4.4" "Audit OWASP, préproduction Coolify & Démo Pilote" "E04" "$M4" \
"**Epic :** E04 — Agents Mastra & Recette
**Dépendances :** US-2.3, US-3.3, US-4.3

### Critères d'acceptation
- [ ] 0 vulnérabilité Critique ou Haute à l'audit OWASP (OKR-5).
- [ ] Déploiement Docker/Coolify vérifié sur \`preprod.*\` puis promu.
- [ ] Démonstration de bout en bout validée auprès des 5 clients pilotes."

echo "=== Terminé : 4 labels, 4 Milestones et 13 Issues prêts pour GitHub Projects ==="
