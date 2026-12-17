#!/usr/bin/env bash
# Crée la base de test CI : schéma 02 → migrations 06/07/08 → jeu d'essai du Var.
# Usage : PGHOST=localhost PGUSER=postgres BASE=datacarbu_test tests/ci/creer_base.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE="${BASE:-datacarbu_test}"
psql -v ON_ERROR_STOP=1 -qc "DROP DATABASE IF EXISTS $BASE" -c "CREATE DATABASE $BASE"
P="psql -v ON_ERROR_STOP=1 -q -d $BASE"
$P -f sql/02_create_schema.sql
$P -f sql/06_collecte_prevision_plateforme.sql
$P -f sql/07_durcissement_sql_libre.sql
$P -f sql/08_supervision.sql
$P -f tests/ci/jeu_essai_83.sql
# Idempotence des migrations (US-1.1) : les rejouer ne doit rien casser
$P -f sql/06_collecte_prevision_plateforme.sql -f sql/07_durcissement_sql_libre.sql -f sql/08_supervision.sql
$P -c "ANALYZE"
echo "Base $BASE prête : $($P -Atc 'SELECT count(*) FROM prix') prix, $($P -Atc 'SELECT count(*) FROM station') stations."
