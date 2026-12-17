#!/usr/bin/env bash
# Régénère jeu_essai_83.sql (extrait open data du Var, janvier 2026) depuis une base complète.
# Usage : SOURCE="host=localhost dbname=datacarbu user=postgres" ./generer_jeu_essai.sh
# Données publiques (prix-carburants, INSEE) + 2 entreprises fictives « (exemple) » : aucune donnée nominative.
set -euo pipefail
S="${SOURCE:?SOURCE manquant}"
OUT="$(dirname "$0")/jeu_essai_83.sql"
bloc() { # bloc <table> <requête>
  echo "COPY $1 FROM stdin;"
  psql "$S" -Atqc "COPY ($2) TO STDOUT"
  echo '\.'
}
ST="SELECT id_pdv FROM station WHERE id_commune LIKE '83%'"
CO="SELECT id_commune FROM commune WHERE id_commune LIKE '83%'"
{
  echo "-- Jeu d'essai CI CarbuSmart : Var (83), janvier 2026. Généré par generer_jeu_essai.sh — ne pas éditer à la main."
  echo "SET client_encoding = 'UTF8';"
  bloc region "SELECT * FROM region"
  bloc departement "SELECT * FROM departement"
  bloc arrondissement "SELECT * FROM arrondissement WHERE id_departement = '83'"
  bloc canton "SELECT * FROM canton WHERE id_departement = '83'"
  bloc commune "SELECT * FROM commune WHERE id_commune IN ($CO)"
  bloc commune_canton "SELECT * FROM commune_canton WHERE id_commune IN ($CO)"
  bloc code_postal_commune "SELECT * FROM code_postal_commune WHERE id_commune IN ($CO)"
  bloc carburant "SELECT * FROM carburant"
  bloc service "SELECT * FROM service"
  bloc station "SELECT * FROM station WHERE id_pdv IN ($ST)"
  bloc station_service "SELECT * FROM station_service WHERE id_pdv IN ($ST)"
  bloc horaire "SELECT * FROM horaire WHERE id_pdv IN ($ST)"
  bloc rupture "SELECT * FROM rupture WHERE id_pdv IN ($ST)"
  bloc "prix (id_pdv, carburant_id, date_maj, prix_carburant)" "SELECT id_pdv, carburant_id, date_maj, prix_carburant FROM prix WHERE id_pdv IN ($ST)"
  bloc prevision_prix "SELECT * FROM prevision_prix WHERE id_departement = '83'"
  bloc entreprise "SELECT * FROM entreprise"
  bloc flotte "SELECT * FROM flotte"
  echo "SELECT setval(s, (SELECT max(entreprise_id) FROM entreprise)) FROM pg_get_serial_sequence('entreprise', 'entreprise_id') s WHERE s IS NOT NULL;"
} > "$OUT"
echo "écrit : $OUT ($(wc -c < "$OUT") octets)"
