import os, sys
from datetime import date
import psycopg
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import prevision_quotidienne as pq  # noqa: E402

DSN = os.environ.get("TEST_DATABASE_URL", "host=/tmp/pgt dbname=datacarbu_test user=postgres")


def test_prevision_ecrit_7_horizons_et_un_modele_retenu():
    with psycopg.connect(DSN, autocommit=True) as c:  # retire les relevés de test de décembre insérés par test_collecte
        c.execute("DELETE FROM prix WHERE id_journal IS NOT NULL")
    n = pq.executer(DSN, aujourd_hui=date(2026, 2, 1))
    assert n > 0
    with psycopg.connect(DSN) as c:
        r = c.execute("""SELECT count(DISTINCT horizon_j), bool_and(borne_basse <= prix_prevu AND prix_prevu <= borne_haute)
                         FROM prevision_prix WHERE date_calcul = '2026-02-01' AND id_departement = '83' AND carburant_id = 1""").fetchone()
        assert r == (7, True)
        retenus = c.execute("""SELECT count(*) FROM prevision_prix WHERE date_calcul = '2026-02-01' AND id_departement = '83'
                               AND carburant_id = 1 AND modele_retenu""").fetchone()[0]
        assert retenus == 7
        # rejouable : même nombre de lignes au second passage
        avant = c.execute("SELECT count(*) FROM prevision_prix WHERE date_calcul = '2026-02-01'").fetchone()[0]
    pq.executer(DSN, aujourd_hui=date(2026, 2, 1))
    with psycopg.connect(DSN) as c:
        assert c.execute("SELECT count(*) FROM prevision_prix WHERE date_calcul = '2026-02-01'").fetchone()[0] == avant
