-- =============================================================================
-- 06_collecte_prevision_plateforme.sql
-- Ajouts E01 à E04 au schéma 3NF (14 tables) : journal de collecte, stations
-- inconnues, prévisions J+7, entreprises clientes, flottes, alertes validées,
-- vues de lecture, rôles applicatifs.
-- Rejouable (IF NOT EXISTS). Exécution :
--   psql -U admin_datacarbu -d datacarbu -f sql/06_collecte_prevision_plateforme.sql
-- Les mots de passe des rôles ne sont jamais écrits ici : ils se posent à part
-- avec ALTER ROLE ... PASSWORD, depuis le gestionnaire de secrets de Coolify.
-- =============================================================================

BEGIN;

-- Rôles (créés sans mot de passe s'ils n'existent pas encore)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin_datacarbu') THEN
        CREATE ROLE admin_datacarbu LOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reader_datacarbu') THEN
        CREATE ROLE reader_datacarbu LOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_datacarbu') THEN
        CREATE ROLE app_datacarbu LOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mastra_datacarbu') THEN
        CREATE ROLE mastra_datacarbu LOGIN;
    END IF;
END
$$;

-- E01 : journal de chaque exécution de la collecte API
CREATE TABLE IF NOT EXISTS journal_collecte (
    id_journal          BIGSERIAL PRIMARY KEY,
    source              VARCHAR(255) NOT NULL,
    debut               TIMESTAMPTZ  NOT NULL DEFAULT now(),
    fin                 TIMESTAMPTZ,
    duree_ms            INTEGER CHECK (duree_ms IS NULL OR duree_ms >= 0),
    tentatives          SMALLINT     NOT NULL DEFAULT 0,
    lignes_recues       INTEGER      NOT NULL DEFAULT 0,
    prix_inseres        INTEGER      NOT NULL DEFAULT 0,
    prix_ignores        INTEGER      NOT NULL DEFAULT 0,
    ruptures_inserees   INTEGER      NOT NULL DEFAULT 0,
    ruptures_cloturees  INTEGER      NOT NULL DEFAULT 0,
    stations_creees     INTEGER      NOT NULL DEFAULT 0,
    stations_inconnues  INTEGER      NOT NULL DEFAULT 0,
    lignes_en_erreur    INTEGER      NOT NULL DEFAULT 0,
    statut              VARCHAR(10)  NOT NULL DEFAULT 'EN_COURS'
        CHECK (statut IN ('EN_COURS', 'SUCCES', 'PARTIEL', 'ECHEC', 'IGNOREE')),
    message_erreur      TEXT
);
CREATE INDEX IF NOT EXISTS idx_journal_collecte_debut ON journal_collecte (debut DESC);

-- Lien de traçabilité : quel passage a inséré chaque prix (NULL pour l'historique S1)
ALTER TABLE prix ADD COLUMN IF NOT EXISTS id_journal BIGINT REFERENCES journal_collecte (id_journal);

-- E01 : stations reçues de l'API mais impossibles à rattacher à une commune
CREATE TABLE IF NOT EXISTS station_inconnue (
    id_pdv        BIGINT PRIMARY KEY,
    cp            CHAR(5),
    ville         VARCHAR(100),
    adresse       VARCHAR(150),
    motif         VARCHAR(200) NOT NULL,
    premiere_vue  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    derniere_vue  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    nb_vues       INTEGER      NOT NULL DEFAULT 1
);

-- E01 : prévisions J+7 par département et carburant, recalculées chaque jour
CREATE TABLE IF NOT EXISTS prevision_prix (
    date_calcul     DATE        NOT NULL,
    id_departement  VARCHAR(3)  NOT NULL REFERENCES departement (id_departement),
    carburant_id    SMALLINT    NOT NULL REFERENCES carburant (carburant_id),
    date_cible      DATE        NOT NULL,
    modele          VARCHAR(10) NOT NULL CHECK (modele IN ('naive', 'ridge')),
    horizon_j       SMALLINT    NOT NULL CHECK (horizon_j BETWEEN 1 AND 7),
    prix_prevu      NUMERIC(8, 3) NOT NULL,
    borne_basse     NUMERIC(8, 3) NOT NULL,
    borne_haute     NUMERIC(8, 3) NOT NULL,
    mae             NUMERIC(8, 4),
    modele_retenu   BOOLEAN     NOT NULL DEFAULT FALSE,
    calcule_le      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (date_calcul, id_departement, carburant_id, date_cible, modele)
);
CREATE INDEX IF NOT EXISTS idx_prevision_lecture ON prevision_prix (id_departement, carburant_id, date_calcul DESC);

-- E02 : entreprises clientes (les comptes utilisateurs vivent dans Keycloak,
-- avec un attribut entreprise_id ; aucune donnée nominative ici)
CREATE TABLE IF NOT EXISTS entreprise (
    entreprise_id  SMALLINT PRIMARY KEY,
    nom            VARCHAR(100) NOT NULL UNIQUE,
    actif          BOOLEAN NOT NULL DEFAULT TRUE
);

-- E03 : paramètres de flotte utilisés par le simulateur et les rapports
CREATE TABLE IF NOT EXISTS flotte (
    entreprise_id      SMALLINT PRIMARY KEY REFERENCES entreprise (entreprise_id),
    nb_vehicules       INTEGER  NOT NULL CHECK (nb_vehicules > 0),
    litres_annuels     INTEGER  NOT NULL CHECK (litres_annuels >= 0),
    part_autoroute     NUMERIC(5, 2) NOT NULL CHECK (part_autoroute BETWEEN 0 AND 100),
    carburant_id       SMALLINT NOT NULL REFERENCES carburant (carburant_id),
    id_departement     VARCHAR(3) NOT NULL REFERENCES departement (id_departement),
    maj_le             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- E04 : alertes et rapports publiés après validation humaine (écrit par l'API)
CREATE TABLE IF NOT EXISTS alerte_client (
    id_alerte        BIGSERIAL PRIMARY KEY,
    entreprise_id    SMALLINT REFERENCES entreprise (entreprise_id),
    type_alerte      VARCHAR(20) NOT NULL CHECK (type_alerte IN ('alerte', 'rapport', 'incident')),
    titre            VARCHAR(200) NOT NULL,
    contenu          TEXT NOT NULL,
    run_id_mastra    VARCHAR(100),
    valide_par       VARCHAR(100) NOT NULL,
    valide_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Vues de lecture (calculs : prix > 0 et <= 5 uniquement, INV-6)
CREATE OR REPLACE VIEW v_station AS
SELECT s.id_pdv,
       s.adresse,
       s.cp,
       c.ville,
       s.id_commune,
       CASE WHEN s.id_commune LIKE '97%' THEN left(s.id_commune, 3) ELSE left(s.id_commune, 2) END AS id_departement,
       s.type_implantation,
       s.latitude / 100000.0  AS lat,
       s.longitude / 100000.0 AS lon,
       s.fermeture_type,
       s.fermeture_debut,
       s.fermeture_fin
FROM station s
JOIN commune c ON c.id_commune = s.id_commune;

CREATE OR REPLACE VIEW v_dernier_prix AS
SELECT DISTINCT ON (p.id_pdv, p.carburant_id)
       p.id_pdv, p.carburant_id, ca.carburant, p.prix_carburant, p.date_maj
FROM prix p
JOIN carburant ca ON ca.carburant_id = p.carburant_id
WHERE p.prix_carburant > 0 AND p.prix_carburant <= 5
ORDER BY p.id_pdv, p.carburant_id, p.date_maj DESC;

CREATE OR REPLACE VIEW v_rupture_en_cours AS
SELECT r.id_pdv, r.carburant_id, r.rupture_debut, r.rupture_type
FROM rupture r
WHERE r.rupture_fin IS NULL OR r.rupture_fin > now();

CREATE INDEX IF NOT EXISTS idx_prix_station_carb_date ON prix (id_pdv, carburant_id, date_maj DESC);

-- Droits : lecture seule pour les agents, lecture + alertes pour l'API
GRANT USAGE ON SCHEMA public TO reader_datacarbu, app_datacarbu;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO reader_datacarbu, app_datacarbu;
GRANT INSERT ON alerte_client TO app_datacarbu;
GRANT INSERT, UPDATE ON flotte TO app_datacarbu;
GRANT USAGE ON SEQUENCE alerte_client_id_alerte_seq TO app_datacarbu;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO admin_datacarbu;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO admin_datacarbu;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO reader_datacarbu, app_datacarbu;

-- Schéma propre à Mastra (mémoire, workflows suspendus, traces) : aucun accès aux données métier en écriture
CREATE SCHEMA IF NOT EXISTS mastra AUTHORIZATION mastra_datacarbu;

-- Garde-fou côté base pour le compte des agents
ALTER ROLE reader_datacarbu SET default_transaction_read_only = on;
ALTER ROLE reader_datacarbu SET statement_timeout = '5s';

COMMIT;
