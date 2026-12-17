-- 08 : mémoire de la supervision (etl/supervision.py) — évite d'envoyer la même alerte toutes les 5 minutes.
-- Idempotent. Écrite uniquement par le conteneur de supervision (rôle ETL), jamais par l'API ni les agents.
CREATE TABLE IF NOT EXISTS supervision_alerte (
    cle       TEXT PRIMARY KEY,           -- ex. 'collecte:echecs', 'url:https://…/api/sante', 'cout:jour'
    derniere  TIMESTAMPTZ NOT NULL,       -- dernier envoi de cette alerte
    message   TEXT NOT NULL
);
REVOKE ALL ON supervision_alerte FROM reader_datacarbu;
