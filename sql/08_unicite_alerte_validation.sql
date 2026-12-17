-- =============================================================================
-- 08_unicite_alerte_validation.sql
-- Garantit qu'un même runId Mastra ne peut pas publier deux alertes en cas de
-- double soumission simultanée sur POST /api/validations/decision.
-- Rejouable (idempotent).
-- =============================================================================

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS idx_alerte_client_run_id_unique
    ON alerte_client (run_id_mastra)
    WHERE run_id_mastra IS NOT NULL;

COMMIT;
