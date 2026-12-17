-- =============================================================================
-- 07_securite_reader_datacarbu.sql
-- Défense en profondeur PostgreSQL pour le rôle lecture seule des agents IA :
--   1. REVOKE SELECT sur les tables sensibles/internes pour reader_datacarbu
--   2. Suppression des privilèges SELECT accordés par défaut sur les futures
--      tables créées dans le schéma public pour reader_datacarbu
-- Rejouable (idempotent). Exécution recommandée :
--   psql -U postgres -d datacarbu -f sql/07_securite_reader_datacarbu.sql
-- =============================================================================

BEGIN;

DO $$
DECLARE
    tbl TEXT;
    role_cible TEXT;
    tables_sensibles TEXT[] := ARRAY[
        'entreprise',
        'flotte',
        'alerte_client',
        'station_inconnue',
        'journal_collecte'
    ];
    roles_createurs TEXT[] := ARRAY['postgres', 'admin_datacarbu', 'mastra_datacarbu'];
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reader_datacarbu') THEN
        -- 1. Révocation explicite sur les tables sensibles existantes
        FOREACH tbl IN ARRAY tables_sensibles LOOP
            IF to_regclass('public.' || tbl) IS NOT NULL THEN
                EXECUTE format('REVOKE SELECT ON TABLE public.%I FROM reader_datacarbu', tbl);
            END IF;
        END LOOP;

        -- 2. Révocation des privilèges par défaut pour le rôle exécutant ce script
        EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM reader_datacarbu';

        -- 3. Révocation des privilèges par défaut posés par les rôles créateurs (01 / 06)
        FOREACH role_cible IN ARRAY roles_createurs LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_cible)
               AND pg_has_role(current_user, role_cible, 'MEMBER') THEN
                EXECUTE format(
                    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE SELECT ON TABLES FROM reader_datacarbu',
                    role_cible
                );
            END IF;
        END LOOP;
    END IF;
END
$$;

COMMIT;
