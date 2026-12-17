-- =============================================================================
-- 07 — Durcissement : rôle dédié au SQL libre des agents (recette sécurité, décembre 2026)
--
-- Faille corrigée (SEC-01) : l'outil requete-sql des agents se connectait avec reader_datacarbu,
-- qui peut lire les tables client (flotte, entreprise, alerte_client). Le filtre de mots-clés
-- se contournait avec un identifiant échappé (U&"fl\006Ftte"), soit une fuite entre clients.
--
-- Correction : le SQL libre passe par un rôle à part, agent_sql_datacarbu, qui ne voit AUCUNE
-- table client. Les outils dédiés (lire-flotte…), écrits par nous et filtrés par entreprise_id,
-- gardent reader_datacarbu. Même si le filtre applicatif est contourné, la base refuse.
--
-- Idempotent. Le mot de passe se pose à part :
--   ALTER ROLE agent_sql_datacarbu PASSWORD '...';   (secret généré par Coolify, jamais dans Git)
-- =============================================================================

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent_sql_datacarbu') THEN
        CREATE ROLE agent_sql_datacarbu LOGIN;
    END IF;
END
$$;

-- Lecture seule par défaut, requêtes courtes, peu de connexions
ALTER ROLE agent_sql_datacarbu SET default_transaction_read_only = on;
ALTER ROLE agent_sql_datacarbu SET statement_timeout = '5s';
ALTER ROLE agent_sql_datacarbu CONNECTION LIMIT 5;

GRANT USAGE ON SCHEMA public TO agent_sql_datacarbu;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO agent_sql_datacarbu;

-- Tables qui portent des données d'un client ou du fonctionnement interne : interdites
REVOKE ALL ON entreprise, flotte, alerte_client, station_inconnue, journal_collecte FROM agent_sql_datacarbu;

-- Les futures tables ne sont pas ouvertes automatiquement à ce rôle
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM agent_sql_datacarbu;

-- Aucune fonction d'accès aux fichiers ou objets larges (déjà refusées aux non-superutilisateurs, on le rend explicite)
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_import(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_export(oid, text) FROM PUBLIC;

COMMIT;

-- Contrôle : doit renvoyer 0 ligne
-- SELECT table_name FROM information_schema.role_table_grants
--  WHERE grantee = 'agent_sql_datacarbu' AND table_name IN ('entreprise','flotte','alerte_client','station_inconnue','journal_collecte');
