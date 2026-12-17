"""Tests unitaires sans PostgreSQL pour prevision_quotidienne (#4)."""
from datetime import date, timedelta

import pandas as pd

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import prevision_quotidienne as pq  # noqa: E402


def _serie_synthetique(debut: date, nb_jours: int = 45) -> pd.DataFrame:
    rows = []
    for dep, base in (("83", 1.72), ("13", 1.75)):
        for i in range(nb_jours):
            j = debut + timedelta(days=i)
            rows.append(
                {
                    "id_departement": dep,
                    "carburant_id": 1,
                    "jour": j,
                    "prix_jour": round(base + 0.001 * i + 0.005 * ((i % 5) - 2), 4),
                }
            )
    return pd.DataFrame(rows)


def test_calculer_previsions_7_horizons_et_un_modele_retenu():
    df = _serie_synthetique(date(2026, 1, 1), 45)
    lignes = pq.calculer_previsions(df, date(2026, 2, 15))
    # 2 départements * 2 modèles * 7 horizons = 28 lignes
    assert len(lignes) == 28
    lignes_83 = [l for l in lignes if l[1] == "83"]
    assert len({l[5] for l in lignes_83}) == 7
    assert all(l[7] <= l[6] <= l[8] for l in lignes_83)
    retenus_83 = [l for l in lignes_83 if l[10] is True]
    assert len(retenus_83) == 7
    assert len({l[4] for l in retenus_83}) == 1


def test_executer_utilise_upsert_idempotent(monkeypatch):
    df = _serie_synthetique(date(2026, 1, 1), 35)
    raw_rows = [(r.id_departement, r.carburant_id, r.jour, r.prix_jour) for r in df.itertuples(index=False)]
    appels_many = []

    class Cur:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def execute(self, sql, params=()):
            self.sql = sql

        def fetchall(self):
            return raw_rows

        def executemany(self, sql, seq):
            appels_many.append((sql, list(seq)))

    class Conn:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def cursor(self):
            return Cur()

        def transaction(self):
            class _Tx:
                def __enter__(self):
                    return None

                def __exit__(self, *args):
                    return False

            return _Tx()

    monkeypatch.setattr(pq.psycopg, "connect", lambda dsn: Conn())
    n = pq.executer("postgresql://unused", aujourd_hui=date(2026, 2, 5))
    assert n == 28
    assert len(appels_many) == 1
    assert "ON CONFLICT (date_calcul, id_departement, carburant_id, date_cible, modele) DO UPDATE" in appels_many[0][0]
