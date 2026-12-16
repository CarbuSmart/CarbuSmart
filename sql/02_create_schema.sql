-- =============================================================================
-- 02_create_schema.sql
-- Création rejouable du schéma relationnel 3NF en 14 tables pour DataCarbu
-- Exécution : psql -U admin_datacarbu -d datacarbu -f sql/02_create_schema.sql
-- =============================================================================

BEGIN;

-- Suppression préalable dans l'ordre inverse des dépendances (rejouable)
DROP TABLE IF EXISTS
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

-- 1. REGION
CREATE TABLE region (
    id_region VARCHAR(2) PRIMARY KEY,
    region    VARCHAR(60) NOT NULL UNIQUE
);

-- 2. DEPARTEMENT
CREATE TABLE departement (
    id_departement VARCHAR(3) PRIMARY KEY,
    departement    VARCHAR(60) NOT NULL UNIQUE,
    id_region      VARCHAR(2) NOT NULL REFERENCES region(id_region)
);

-- 3. ARRONDISSEMENT
CREATE TABLE arrondissement (
    id_arrondissement VARCHAR(4) PRIMARY KEY,
    arrondissement    VARCHAR(60) NOT NULL,
    id_departement    VARCHAR(3) NOT NULL REFERENCES departement(id_departement)
);

-- 4. CANTON
CREATE TABLE canton (
    id_canton      VARCHAR(5) PRIMARY KEY,
    canton         VARCHAR(80) NOT NULL,
    id_departement VARCHAR(3) NOT NULL REFERENCES departement(id_departement)
);

-- 5. COMMUNE (id_arrondissement nullable pour les 17 communes de Mayotte 976)
CREATE TABLE commune (
    id_commune                VARCHAR(5) PRIMARY KEY,
    ville                     VARCHAR(100) NOT NULL,
    id_arrondissement         VARCHAR(4) REFERENCES arrondissement(id_arrondissement),
    population_municipale     INTEGER CHECK (population_municipale IS NULL OR population_municipale >= 0),
    population_comptee_a_part INTEGER CHECK (population_comptee_a_part IS NULL OR population_comptee_a_part >= 0)
);

-- 6. COMMUNE_CANTON
CREATE TABLE commune_canton (
    id_commune VARCHAR(5) NOT NULL REFERENCES commune(id_commune),
    id_canton  VARCHAR(5) NOT NULL REFERENCES canton(id_canton),
    PRIMARY KEY (id_commune, id_canton)
);

-- 7. CODE_POSTAL_COMMUNE
CREATE TABLE code_postal_commune (
    cp         CHAR(5) NOT NULL,
    id_commune VARCHAR(5) NOT NULL REFERENCES commune(id_commune),
    PRIMARY KEY (cp, id_commune)
);

-- 8. STATION
CREATE TABLE station (
    id_pdv            BIGINT PRIMARY KEY,
    adresse           VARCHAR(150) NOT NULL,
    cp                CHAR(5) NOT NULL,
    id_commune        VARCHAR(5) NOT NULL REFERENCES commune(id_commune),
    type_implantation CHAR(1) NOT NULL CHECK (type_implantation IN ('A', 'R', 'N')),
    latitude          DOUBLE PRECISION,
    longitude         DOUBLE PRECISION,
    fermeture_type    CHAR(1) CHECK (fermeture_type IS NULL OR fermeture_type IN ('D', 'T')),
    fermeture_debut   TIMESTAMP,
    fermeture_fin     TIMESTAMP,
    CONSTRAINT chk_station_fermeture_dates CHECK (
        fermeture_fin IS NULL OR fermeture_debut IS NULL OR fermeture_fin >= fermeture_debut
    )
);

-- 9. CARBURANT
CREATE TABLE carburant (
    carburant_id SMALLINT PRIMARY KEY,
    carburant    VARCHAR(20) NOT NULL UNIQUE
);

-- 10. PRIX (les éventuels prix aberrants <= 0 ou > 5 sont conservés en base sans bloquer l'import)
CREATE TABLE prix (
    id_pdv         BIGINT NOT NULL REFERENCES station(id_pdv),
    carburant_id   SMALLINT NOT NULL REFERENCES carburant(carburant_id),
    date_maj       TIMESTAMP NOT NULL,
    prix_carburant NUMERIC(8, 3) NOT NULL,
    PRIMARY KEY (id_pdv, carburant_id, date_maj)
);

-- 11. RUPTURE
CREATE TABLE rupture (
    id_pdv        BIGINT NOT NULL REFERENCES station(id_pdv),
    carburant_id  SMALLINT NOT NULL REFERENCES carburant(carburant_id),
    rupture_debut TIMESTAMP NOT NULL,
    rupture_fin   TIMESTAMP,
    rupture_type  VARCHAR(15) CHECK (rupture_type IS NULL OR rupture_type IN ('definitive', 'temporaire')),
    PRIMARY KEY (id_pdv, carburant_id, rupture_debut)
);

-- 12. SERVICE
CREATE TABLE service (
    service_id SMALLINT PRIMARY KEY,
    service    VARCHAR(100) NOT NULL UNIQUE
);

-- 13. STATION_SERVICE
CREATE TABLE station_service (
    id_pdv     BIGINT NOT NULL REFERENCES station(id_pdv),
    service_id SMALLINT NOT NULL REFERENCES service(service_id),
    PRIMARY KEY (id_pdv, service_id)
);

-- 14. HORAIRE
CREATE TABLE horaire (
    id_pdv      BIGINT NOT NULL REFERENCES station(id_pdv),
    jour        VARCHAR(10) NOT NULL CHECK (jour IN ('Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche')),
    statut      VARCHAR(20) NOT NULL CHECK (statut IN ('Ouvert', 'Ferme', 'Non renseigne')),
    ouverture_1 TIME,
    fermeture_1 TIME,
    ouverture_2 TIME,
    fermeture_2 TIME,
    PRIMARY KEY (id_pdv, jour)
);

-- Index sur les clés étrangères et colonnes de filtrage analytique
CREATE INDEX idx_departement_region    ON departement (id_region);
CREATE INDEX idx_arrondissement_dept   ON arrondissement (id_departement);
CREATE INDEX idx_canton_dept           ON canton (id_departement);
CREATE INDEX idx_commune_arr           ON commune (id_arrondissement);
CREATE INDEX idx_commune_ville         ON commune (ville);
CREATE INDEX idx_commune_canton_can    ON commune_canton (id_canton);
CREATE INDEX idx_cp_commune_com        ON code_postal_commune (id_commune);
CREATE INDEX idx_station_commune       ON station (id_commune);
CREATE INDEX idx_station_cp            ON station (cp);
CREATE INDEX idx_station_implantation  ON station (type_implantation);
CREATE INDEX idx_prix_carburant_date   ON prix (carburant_id, date_maj);
CREATE INDEX idx_prix_date_maj         ON prix (date_maj);
CREATE INDEX idx_rupture_carburant     ON rupture (carburant_id);
CREATE INDEX idx_station_service_srv   ON station_service (service_id);

-- Droits d'accès (sécurisés si les rôles existent déjà)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin_datacarbu') THEN
        GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO admin_datacarbu;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reader_datacarbu') THEN
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO reader_datacarbu;
    END IF;
END
$$;

COMMIT;
