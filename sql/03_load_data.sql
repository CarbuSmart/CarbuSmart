-- =============================================================================
-- 03_load_data.sql
-- Chargement rejouable des 14 fichiers CSV UTF-8 (séparateur ';') depuis data_clean/
-- dans l'ordre topologique des clés étrangères.
-- Lancer psql depuis 'c:\Users\hippo\Downloads\Dossier DataCarbu' :
--   psql -U admin_datacarbu -d datacarbu -f sql/03_load_data.sql
-- =============================================================================

-- Nettoyage préalable pour garantir la rejouabilité
TRUNCATE TABLE
    horaire,
    station_service,
    service,
    rupture,
    prix,
    carburant,
    station,
    code_postal_commune,
    commune_canton,
    commune,
    canton,
    arrondissement,
    departement,
    region
CASCADE;

-- 1. Référentiels géographiques INSEE 2026 & La Poste
\copy region (id_region, region) FROM 'data_clean/region.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy departement (id_departement, departement, id_region) FROM 'data_clean/departement.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy arrondissement (id_arrondissement, arrondissement, id_departement) FROM 'data_clean/arrondissement.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy canton (id_canton, canton, id_departement) FROM 'data_clean/canton.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy commune (id_commune, ville, id_arrondissement, population_municipale, population_comptee_a_part) FROM 'data_clean/commune.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy commune_canton (id_commune, id_canton) FROM 'data_clean/commune_canton.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy code_postal_commune (cp, id_commune) FROM 'data_clean/code_postal_commune.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')

-- 2. Entités centrales et catalogues métiers
\copy station (id_pdv, adresse, cp, id_commune, type_implantation, latitude, longitude, fermeture_type, fermeture_debut, fermeture_fin) FROM 'data_clean/station.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy carburant (carburant_id, carburant) FROM 'data_clean/carburant.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy service (service_id, service) FROM 'data_clean/service.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')

-- 3. Tables dépendantes (associations, horaires et faits)
\copy station_service (id_pdv, service_id) FROM 'data_clean/station_service.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy horaire (id_pdv, jour, statut, ouverture_1, fermeture_1, ouverture_2, fermeture_2) FROM 'data_clean/horaire.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy prix (id_pdv, carburant_id, date_maj, prix_carburant) FROM 'data_clean/prix.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')
\copy rupture (id_pdv, carburant_id, rupture_debut, rupture_fin, rupture_type) FROM 'data_clean/rupture.csv' WITH (FORMAT csv, HEADER true, DELIMITER ';', NULL '', ENCODING 'UTF8')

-- Mise à jour des statistiques du planificateur PostgreSQL
ANALYZE;
