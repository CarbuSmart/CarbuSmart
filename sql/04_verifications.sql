-- =============================================================================
-- 04_verifications.sql
-- Contrôles post-chargement : volumétrie des 14 tables, anomalies et intégrité FK
-- Exécution : psql -U reader_datacarbu -d datacarbu -f sql/04_verifications.sql
-- =============================================================================

-- 1. Comptage du nombre de lignes des 14 tables
SELECT 'region' AS table_name, COUNT(*) AS nb_lignes FROM region
UNION ALL SELECT 'departement', COUNT(*) FROM departement
UNION ALL SELECT 'arrondissement', COUNT(*) FROM arrondissement
UNION ALL SELECT 'canton', COUNT(*) FROM canton
UNION ALL SELECT 'commune', COUNT(*) FROM commune
UNION ALL SELECT 'commune_canton', COUNT(*) FROM commune_canton
UNION ALL SELECT 'code_postal_commune', COUNT(*) FROM code_postal_commune
UNION ALL SELECT 'station', COUNT(*) FROM station
UNION ALL SELECT 'carburant', COUNT(*) FROM carburant
UNION ALL SELECT 'prix', COUNT(*) FROM prix
UNION ALL SELECT 'rupture', COUNT(*) FROM rupture
UNION ALL SELECT 'service', COUNT(*) FROM service
UNION ALL SELECT 'station_service', COUNT(*) FROM station_service
UNION ALL SELECT 'horaire', COUNT(*) FROM horaire
ORDER BY nb_lignes DESC;

-- 2. Détection des prix aberrants conservés en base (<= 0 ou > 5 €/L)
SELECT id_pdv, carburant_id, date_maj, prix_carburant
FROM prix
WHERE prix_carburant <= 0 OR prix_carburant > 5;

-- 3. Signalement éventuel de ruptures avec date de fin antérieure au début
SELECT id_pdv, carburant_id, rupture_debut, rupture_fin, rupture_type
FROM rupture
WHERE rupture_fin IS NOT NULL AND rupture_fin < rupture_debut;

-- 4. Vérification complète de l'absence de clés étrangères orphelines (chaque ligne doit retourner 0)
SELECT 'departement -> region' AS controle_fk, COUNT(*) AS nb_orphelins
FROM departement d LEFT JOIN region r ON d.id_region = r.id_region
WHERE r.id_region IS NULL
UNION ALL
SELECT 'arrondissement -> departement', COUNT(*)
FROM arrondissement a LEFT JOIN departement d ON a.id_departement = d.id_departement
WHERE d.id_departement IS NULL
UNION ALL
SELECT 'canton -> departement', COUNT(*)
FROM canton ct LEFT JOIN departement d ON ct.id_departement = d.id_departement
WHERE d.id_departement IS NULL
UNION ALL
SELECT 'commune -> arrondissement (hors NULL)', COUNT(*)
FROM commune c LEFT JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
WHERE c.id_arrondissement IS NOT NULL AND a.id_arrondissement IS NULL
UNION ALL
SELECT 'commune_canton -> commune', COUNT(*)
FROM commune_canton cc LEFT JOIN commune c ON cc.id_commune = c.id_commune
WHERE c.id_commune IS NULL
UNION ALL
SELECT 'commune_canton -> canton', COUNT(*)
FROM commune_canton cc LEFT JOIN canton ct ON cc.id_canton = ct.id_canton
WHERE ct.id_canton IS NULL
UNION ALL
SELECT 'code_postal_commune -> commune', COUNT(*)
FROM code_postal_commune cpc LEFT JOIN commune c ON cpc.id_commune = c.id_commune
WHERE c.id_commune IS NULL
UNION ALL
SELECT 'station -> commune', COUNT(*)
FROM station s LEFT JOIN commune c ON s.id_commune = c.id_commune
WHERE c.id_commune IS NULL
UNION ALL
SELECT 'prix -> station', COUNT(*)
FROM prix p LEFT JOIN station s ON p.id_pdv = s.id_pdv
WHERE s.id_pdv IS NULL
UNION ALL
SELECT 'prix -> carburant', COUNT(*)
FROM prix p LEFT JOIN carburant cb ON p.carburant_id = cb.carburant_id
WHERE cb.carburant_id IS NULL
UNION ALL
SELECT 'rupture -> station', COUNT(*)
FROM rupture ru LEFT JOIN station s ON ru.id_pdv = s.id_pdv
WHERE s.id_pdv IS NULL
UNION ALL
SELECT 'rupture -> carburant', COUNT(*)
FROM rupture ru LEFT JOIN carburant cb ON ru.carburant_id = cb.carburant_id
WHERE cb.carburant_id IS NULL
UNION ALL
SELECT 'station_service -> station', COUNT(*)
FROM station_service ss LEFT JOIN station s ON ss.id_pdv = s.id_pdv
WHERE s.id_pdv IS NULL
UNION ALL
SELECT 'station_service -> service', COUNT(*)
FROM station_service ss LEFT JOIN service sv ON ss.service_id = sv.service_id
WHERE sv.service_id IS NULL
UNION ALL
SELECT 'horaire -> station', COUNT(*)
FROM horaire h LEFT JOIN station s ON h.id_pdv = s.id_pdv
WHERE s.id_pdv IS NULL;

-- 5. Vérification de l'absence de doublons sur les clés primaires (chaque ligne doit retourner 0)
SELECT 'region (id_region)' AS controle_pk_doublons, COUNT(*) - COUNT(DISTINCT id_region) AS nb_doublons FROM region
UNION ALL SELECT 'departement (id_departement)', COUNT(*) - COUNT(DISTINCT id_departement) FROM departement
UNION ALL SELECT 'arrondissement (id_arrondissement)', COUNT(*) - COUNT(DISTINCT id_arrondissement) FROM arrondissement
UNION ALL SELECT 'canton (id_canton)', COUNT(*) - COUNT(DISTINCT id_canton) FROM canton
UNION ALL SELECT 'commune (id_commune)', COUNT(*) - COUNT(DISTINCT id_commune) FROM commune
UNION ALL SELECT 'commune_canton (id_commune, id_canton)', COUNT(*) - COUNT(DISTINCT (id_commune, id_canton)) FROM commune_canton
UNION ALL SELECT 'code_postal_commune (cp, id_commune)', COUNT(*) - COUNT(DISTINCT (cp, id_commune)) FROM code_postal_commune
UNION ALL SELECT 'station (id_pdv)', COUNT(*) - COUNT(DISTINCT id_pdv) FROM station
UNION ALL SELECT 'carburant (carburant_id)', COUNT(*) - COUNT(DISTINCT carburant_id) FROM carburant
UNION ALL SELECT 'prix (id_pdv, carburant_id, date_maj)', COUNT(*) - COUNT(DISTINCT (id_pdv, carburant_id, date_maj)) FROM prix
UNION ALL SELECT 'rupture (id_pdv, carburant_id, rupture_debut)', COUNT(*) - COUNT(DISTINCT (id_pdv, carburant_id, rupture_debut)) FROM rupture
UNION ALL SELECT 'service (service_id)', COUNT(*) - COUNT(DISTINCT service_id) FROM service
UNION ALL SELECT 'station_service (id_pdv, service_id)', COUNT(*) - COUNT(DISTINCT (id_pdv, service_id)) FROM station_service
UNION ALL SELECT 'horaire (id_pdv, jour)', COUNT(*) - COUNT(DISTINCT (id_pdv, jour)) FROM horaire;
