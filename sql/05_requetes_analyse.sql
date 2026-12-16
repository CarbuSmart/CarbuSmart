-- 1. Nombre de stations actives par région, classées par ordre décroissant
SELECT 
    r.region AS nom_region,
    COUNT(s.id_pdv) AS nb_stations_actives
FROM station s
JOIN commune c ON s.id_commune = c.id_commune
JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
JOIN departement d ON a.id_departement = d.id_departement
JOIN region r ON d.id_region = r.id_region
WHERE s.fermeture_type IS NULL
GROUP BY r.id_region, r.region
ORDER BY nb_stations_actives DESC;

-- 2. Prix moyen de chaque carburant sur la période, pour la France entière
SELECT 
    cb.carburant AS type_carburant,
    COUNT(*) AS nb_releves_valides,
    ROUND(AVG(p.prix_carburant), 3) AS prix_moyen_euros_litre
FROM prix p
JOIN carburant cb ON p.carburant_id = cb.carburant_id
WHERE p.prix_carburant > 0 AND p.prix_carburant <= 5
GROUP BY cb.carburant_id, cb.carburant
ORDER BY prix_moyen_euros_litre DESC;

-- 3. Liste des 10 départements où le gazole est le plus cher en moyenne
SELECT 
    d.id_departement AS code_departement,
    d.departement AS nom_departement,
    ROUND(AVG(p.prix_carburant), 3) AS prix_moyen_gazole
FROM prix p
JOIN carburant cb ON p.carburant_id = cb.carburant_id
JOIN station s ON p.id_pdv = s.id_pdv
JOIN commune c ON s.id_commune = c.id_commune
JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
JOIN departement d ON a.id_departement = d.id_departement
WHERE cb.carburant = 'Gazole'
  AND p.prix_carburant > 0 AND p.prix_carburant <= 5
GROUP BY d.id_departement, d.departement
ORDER BY prix_moyen_gazole DESC
LIMIT 10;

-- 4. Écart de prix moyen (%) entre autoroute (A) et route (R), par carburant
SELECT 
    cb.carburant AS type_carburant,
    ROUND(AVG(CASE WHEN s.type_implantation = 'R' THEN p.prix_carburant END), 3) AS prix_moyen_route,
    ROUND(AVG(CASE WHEN s.type_implantation = 'A' THEN p.prix_carburant END), 3) AS prix_moyen_autoroute,
    ROUND(
        (AVG(CASE WHEN s.type_implantation = 'A' THEN p.prix_carburant END) - 
         AVG(CASE WHEN s.type_implantation = 'R' THEN p.prix_carburant END)) 
        / AVG(CASE WHEN s.type_implantation = 'R' THEN p.prix_carburant END) * 100, 
    2) AS surcout_autoroute_pourcent
FROM prix p
JOIN carburant cb ON p.carburant_id = cb.carburant_id
JOIN station s ON p.id_pdv = s.id_pdv
WHERE p.prix_carburant > 0 AND p.prix_carburant <= 5
GROUP BY cb.carburant_id, cb.carburant
ORDER BY surcout_autoroute_pourcent DESC;

-- 5. Évolution du prix moyen hebdomadaire du gazole sur la période
SELECT 
    DATE_TRUNC('week', p.date_maj)::DATE AS debut_semaine,
    COUNT(*) AS nb_releves,
    ROUND(AVG(p.prix_carburant), 3) AS prix_moyen_gazole
FROM prix p
JOIN carburant cb ON p.carburant_id = cb.carburant_id
WHERE cb.carburant = 'Gazole'
  AND p.prix_carburant > 0 AND p.prix_carburant <= 5
GROUP BY DATE_TRUNC('week', p.date_maj)
ORDER BY debut_semaine ASC;

-- 6. Taux d'évolution du prix moyen du SP95-E10 entre le premier et le dernier mois
WITH mensuel AS (
    SELECT 
        DATE_TRUNC('month', p.date_maj)::DATE AS mois,
        AVG(p.prix_carburant) AS prix_moyen
    FROM prix p
    JOIN carburant cb ON p.carburant_id = cb.carburant_id
    WHERE cb.carburant IN ('E10', 'SP95-E10')
      AND p.prix_carburant > 0 AND p.prix_carburant <= 5
    GROUP BY DATE_TRUNC('month', p.date_maj)
)
SELECT 
    m1.mois AS premier_mois,
    ROUND(m1.prix_moyen, 3) AS prix_premier_mois,
    m2.mois AS dernier_mois,
    ROUND(m2.prix_moyen, 3) AS prix_dernier_mois,
    ROUND(((m2.prix_moyen - m1.prix_moyen) / m1.prix_moyen) * 100, 2) AS taux_evolution_pourcent
FROM mensuel m1
CROSS JOIN mensuel m2
WHERE m1.mois = (SELECT MIN(mois) FROM mensuel)
  AND m2.mois = (SELECT MAX(mois) FROM mensuel);

-- 7. Proportion de stations proposant de l'E85 dans chaque région
SELECT 
    r.region AS nom_region,
    COUNT(DISTINCT s.id_pdv) AS total_stations,
    COUNT(DISTINCT CASE WHEN cb.carburant = 'E85' THEN p.id_pdv END) AS stations_avec_e85,
    ROUND(
        COUNT(DISTINCT CASE WHEN cb.carburant = 'E85' THEN p.id_pdv END)::NUMERIC 
        / NULLIF(COUNT(DISTINCT s.id_pdv), 0) * 100, 
    2) AS proportion_e85_pourcent
FROM station s
JOIN commune c ON s.id_commune = c.id_commune
JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
JOIN departement d ON a.id_departement = d.id_departement
JOIN region r ON d.id_region = r.id_region
LEFT JOIN prix p ON s.id_pdv = p.id_pdv
    AND p.prix_carburant > 0 AND p.prix_carburant <= 5
LEFT JOIN carburant cb ON p.carburant_id = cb.carburant_id
GROUP BY r.id_region, r.region
ORDER BY proportion_e85_pourcent DESC;

-- 8. Top 20 des stations ayant connu le plus de ruptures de stock + durée cumulée
SELECT 
    s.id_pdv AS identifiant_station,
    s.adresse AS adresse_station,
    c.ville AS commune,
    COUNT(*) AS nb_ruptures,
    ROUND(SUM(EXTRACT(EPOCH FROM (COALESCE(ru.rupture_fin, CURRENT_TIMESTAMP) - ru.rupture_debut)) / 3600), 1) AS duree_cumulee_heures
FROM rupture ru
JOIN station s ON ru.id_pdv = s.id_pdv
JOIN commune c ON s.id_commune = c.id_commune
GROUP BY s.id_pdv, s.adresse, c.ville
ORDER BY nb_ruptures DESC, duree_cumulee_heures DESC
LIMIT 20;

-- 9. Classement des régions selon le nombre de stations pour 10 000 habitants
WITH pop_region AS (
    SELECT 
        d.id_region,
        SUM(COALESCE(c.population_municipale, 0) + COALESCE(c.population_comptee_a_part, 0)) AS population_totale
    FROM commune c
    JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
    JOIN departement d ON a.id_departement = d.id_departement
    GROUP BY d.id_region
),
stations_region AS (
    SELECT 
        d.id_region,
        COUNT(s.id_pdv) AS nb_stations
    FROM station s
    JOIN commune c ON s.id_commune = c.id_commune
    JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
    JOIN departement d ON a.id_departement = d.id_departement
    GROUP BY d.id_region
)
SELECT 
    r.region AS nom_region,
    sr.nb_stations,
    pr.population_totale,
    ROUND((sr.nb_stations::NUMERIC / NULLIF(pr.population_totale, 0)) * 10000, 2) AS stations_pour_10000_hab
FROM region r
JOIN pop_region pr ON r.id_region = pr.id_region
JOIN stations_region sr ON r.id_region = sr.id_region
ORDER BY stations_pour_10000_hab DESC;

-- 10. Communes de plus de 20 000 habitants sans aucune station ouverte 24h/24
SELECT 
    c.id_commune AS code_insee,
    c.ville AS nom_commune,
    (COALESCE(c.population_municipale, 0) + COALESCE(c.population_comptee_a_part, 0)) AS population_totale
FROM commune c
WHERE (COALESCE(c.population_municipale, 0) + COALESCE(c.population_comptee_a_part, 0)) > 20000
  AND NOT EXISTS (
      SELECT 1
      FROM station s
      JOIN station_service ss ON s.id_pdv = ss.id_pdv
      JOIN service sv ON ss.service_id = sv.service_id
      WHERE s.id_commune = c.id_commune
        AND sv.service ILIKE '%24/24%'
  )
ORDER BY population_totale DESC;

-- 11. Les 3 stations les moins chères en gazole dans les départements 13, 33, 59, 69 et 75
WITH classement_gazole AS (
    SELECT 
        d.id_departement AS code_dept,
        d.departement AS nom_dept,
        s.id_pdv AS identifiant_station,
        s.adresse,
        c.ville AS commune,
        ROUND(AVG(p.prix_carburant), 3) AS prix_moyen_gazole,
        ROW_NUMBER() OVER (PARTITION BY d.id_departement ORDER BY AVG(p.prix_carburant) ASC) AS rang
    FROM prix p
    JOIN carburant cb ON p.carburant_id = cb.carburant_id
    JOIN station s ON p.id_pdv = s.id_pdv
    JOIN commune c ON s.id_commune = c.id_commune
    JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
    JOIN departement d ON a.id_departement = d.id_departement
    WHERE cb.carburant = 'Gazole'
      AND d.id_departement IN ('13', '33', '59', '69', '75')
      AND p.prix_carburant > 0 AND p.prix_carburant <= 5
    GROUP BY d.id_departement, d.departement, s.id_pdv, s.adresse, c.ville
)
SELECT code_dept, nom_dept, rang, identifiant_station, adresse, commune, prix_moyen_gazole
FROM classement_gazole
WHERE rang <= 3
ORDER BY code_dept, rang;

-- 12. Nombre moyen de changements de prix par station et par semaine selon l'implantation
WITH changements_hebdo AS (
    SELECT 
        s.type_implantation,
        p.id_pdv,
        DATE_TRUNC('week', p.date_maj) AS semaine,
        COUNT(*) AS nb_changements
    FROM prix p
    JOIN station s ON p.id_pdv = s.id_pdv
    WHERE p.prix_carburant > 0 AND p.prix_carburant <= 5
    GROUP BY s.type_implantation, p.id_pdv, DATE_TRUNC('week', p.date_maj)
)
SELECT 
    CASE type_implantation
        WHEN 'A' THEN 'Autoroute'
        WHEN 'R' THEN 'Route'
        ELSE 'Non renseigné'
    END AS type_reseau,
    ROUND(AVG(nb_changements), 2) AS moyenne_changements_par_station_semaine
FROM changements_hebdo
GROUP BY type_implantation;

-- 13. Top 5 des services les plus fréquents parmi les 10 % de stations les moins chères en gazole
WITH stations_gazole AS (
    SELECT 
        p.id_pdv,
        AVG(p.prix_carburant) AS prix_moyen,
        NTILE(10) OVER (ORDER BY AVG(p.prix_carburant) ASC) AS decile_prix
    FROM prix p
    JOIN carburant cb ON p.carburant_id = cb.carburant_id
    WHERE cb.carburant = 'Gazole'
      AND p.prix_carburant > 0 AND p.prix_carburant <= 5
    GROUP BY p.id_pdv
),
stats_services AS (
    SELECT 
        sv.service AS nom_service,
        COUNT(DISTINCT CASE WHEN sg.decile_prix = 1 THEN ss.id_pdv END) AS nb_top10_moins_cheres,
        COUNT(DISTINCT ss.id_pdv) AS nb_total_stations_service
    FROM service sv
    JOIN station_service ss ON sv.service_id = ss.service_id
    LEFT JOIN stations_gazole sg ON ss.id_pdv = sg.id_pdv
    GROUP BY sv.service_id, sv.service
)
SELECT 
    nom_service,
    ROUND(nb_top10_moins_cheres::NUMERIC / (SELECT COUNT(*) FROM stations_gazole WHERE decile_prix = 1) * 100, 1) AS pct_dans_top10_moins_cheres,
    ROUND(nb_total_stations_service::NUMERIC / (SELECT COUNT(*) FROM station) * 100, 1) AS pct_ensemble_stations
FROM stats_services
ORDER BY pct_dans_top10_moins_cheres DESC
LIMIT 5;

-- 14. Les 10 départements où l'écart de prix moyen du gazole entre stations est le plus grand
WITH prix_station_gazole AS (
    SELECT 
        d.id_departement,
        d.departement,
        s.id_pdv,
        AVG(p.prix_carburant) AS prix_moyen_station
    FROM prix p
    JOIN carburant cb ON p.carburant_id = cb.carburant_id
    JOIN station s ON p.id_pdv = s.id_pdv
    JOIN commune c ON s.id_commune = c.id_commune
    JOIN arrondissement a ON c.id_arrondissement = a.id_arrondissement
    JOIN departement d ON a.id_departement = d.id_departement
    WHERE cb.carburant = 'Gazole'
      AND p.prix_carburant > 0 AND p.prix_carburant <= 5
    GROUP BY d.id_departement, d.departement, s.id_pdv
)
SELECT 
    id_departement AS code_departement,
    departement AS nom_departement,
    ROUND(MIN(prix_moyen_station), 3) AS station_moins_chere,
    ROUND(MAX(prix_moyen_station), 3) AS station_plus_chere,
    ROUND(MAX(prix_moyen_station) - MIN(prix_moyen_station), 3) AS ecart_max_euros
FROM prix_station_gazole
GROUP BY id_departement, departement
HAVING COUNT(*) >= 2
ORDER BY ecart_max_euros DESC
LIMIT 10;

-- 15. Économie mensuelle théorique (50 véhicules x 150 L = 7 500 L/mois) : station la moins chère vs moyenne communale
WITH prix_station_commune AS (
    SELECT 
        c.id_commune,
        c.ville,
        s.id_pdv,
        AVG(p.prix_carburant) AS prix_moyen_station
    FROM prix p
    JOIN carburant cb ON p.carburant_id = cb.carburant_id
    JOIN station s ON p.id_pdv = s.id_pdv
    JOIN commune c ON s.id_commune = c.id_commune
    WHERE cb.carburant = 'Gazole'
      AND p.prix_carburant > 0 AND p.prix_carburant <= 5
    GROUP BY c.id_commune, c.ville, s.id_pdv
),
economie_par_commune AS (
    SELECT 
        id_commune,
        ville,
        COUNT(*) AS nb_stations_gazole,
        AVG(prix_moyen_station) AS prix_moyen_communal,
        MIN(prix_moyen_station) AS prix_min_communal,
        (AVG(prix_moyen_station) - MIN(prix_moyen_station)) * 7500 AS economie_mensuelle_euros
    FROM prix_station_commune
    GROUP BY id_commune, ville
    HAVING COUNT(*) >= 2
)
SELECT 
    COUNT(*) AS nb_communes_multi_stations,
    ROUND(AVG(prix_moyen_communal - prix_min_communal), 3) AS gain_moyen_par_litre_euros,
    ROUND(AVG(economie_mensuelle_euros), 2) AS economie_mensuelle_moyenne_flotte_euros,
    ROUND(MAX(economie_mensuelle_euros), 2) AS economie_mensuelle_max_commune_euros
FROM economie_par_commune;