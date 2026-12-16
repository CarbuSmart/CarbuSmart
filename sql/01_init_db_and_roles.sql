-- =============================================================================
-- 01_init_db_and_roles.sql
-- Initialisation idempotente de la base 'datacarbu' (UTF8) et des rôles
-- Exécution recommandée en tant que superutilisateur (postgres) :
--   psql -U postgres -f sql/01_init_db_and_roles.sql
-- =============================================================================

-- 1. Création des rôles si inexistants (idempotent)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin_datacarbu') THEN
        CREATE ROLE admin_datacarbu WITH LOGIN PASSWORD 'CHANGE_ME_ADMIN_PASSWORD';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reader_datacarbu') THEN
        CREATE ROLE reader_datacarbu WITH LOGIN PASSWORD 'CHANGE_ME_READER_PASSWORD';
    END IF;
END
$$;

-- 2. Création de la base de données 'datacarbu' en UTF8 si inexistante (\gexec)
SELECT 'CREATE DATABASE datacarbu WITH OWNER = admin_datacarbu ENCODING = ''UTF8'' TEMPLATE = template0'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'datacarbu')\gexec

-- 3. Attribution des privilèges sur la base
GRANT ALL PRIVILEGES ON DATABASE datacarbu TO admin_datacarbu;
GRANT CONNECT ON DATABASE datacarbu TO reader_datacarbu;

-- 4. Connexion à la base datacarbu pour configurer le schéma public et les droits par défaut
\c datacarbu

ALTER SCHEMA public OWNER TO admin_datacarbu;
GRANT ALL PRIVILEGES ON SCHEMA public TO admin_datacarbu;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO admin_datacarbu;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO admin_datacarbu;

GRANT USAGE ON SCHEMA public TO reader_datacarbu;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO reader_datacarbu;

-- Droits automatiques en lecture seule sur les tables créées ultérieurement par admin_datacarbu ou postgres
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT ON TABLES TO reader_datacarbu;
ALTER DEFAULT PRIVILEGES FOR ROLE admin_datacarbu IN SCHEMA public
    GRANT SELECT ON TABLES TO reader_datacarbu;
