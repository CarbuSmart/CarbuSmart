"""Tests unitaires sans PostgreSQL pour collecte_api (#15)."""
import json
import os
import sys

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import collecte_api as ca  # noqa: E402


class FauxCurseur:
    def __init__(self, row):
        self._row = row

    def fetchone(self):
        return self._row


class FausseConnexion:
    def __init__(self):
        self.maj_journal = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=()):
        if sql.startswith("INSERT INTO journal_collecte"):
            return FauxCurseur((42,))
        if sql.startswith("SELECT pg_try_advisory_lock"):
            return FauxCurseur((True,))
        if sql.startswith("UPDATE journal_collecte"):
            self.maj_journal = params
        return FauxCurseur(None)


class FauxHttpVide:
    def get(self, url, timeout, headers):
        rep = requests.Response()
        rep.status_code = 200
        rep._content = json.dumps({"results": []}).encode()
        return rep


def test_bilan_statut_echec_si_zero_lignes():
    assert ca.Bilan(lignes_recues=0).statut() == "ECHEC"
    assert ca.Bilan(lignes_recues=1).statut() == "SUCCES"


def test_executer_payload_vide_marque_echec(monkeypatch):
    conn = FausseConnexion()
    monkeypatch.setattr(ca.psycopg, "connect", lambda dsn, autocommit=True: conn)
    id_j, statut = ca.executer("postgresql://unused", session=FauxHttpVide(), pause=lambda s: None)
    assert id_j == 42
    assert statut == "ECHEC"
    assert conn.maj_journal is not None
    assert conn.maj_journal[-3] == "ECHEC"
    assert "vide" in conn.maj_journal[-2]


class CurseurTraitement:
    def __init__(self, log_sql):
        self.log_sql = log_sql
        self._rows = []
        self._one = None
        self.rowcount = 1

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=()):
        self.log_sql.append((sql.strip(), params))
        if sql.lstrip().startswith("SELECT id_pdv, adresse"):
            self._rows = [(99000001, "1 avenue de test", "83500", "83126", "R", 43.1007, 5.8788, None, None, None)]
        elif sql.lstrip().startswith("SELECT id_pdv, jour"):
            self._rows = [(99000001, "Lundi", "Ouvert", "07:00:00", "20:00:00", None, None)]
        elif sql.lstrip().startswith("SELECT id_pdv, service_id"):
            self._rows = [(99000001, 1)]
        elif sql.lstrip().startswith("SELECT DISTINCT ON"):
            self._rows = []
        elif sql.lstrip().startswith("SELECT id_pdv, carburant_id, rupture_debut"):
            self._rows = [(99000001, 6, ca.en_date("2026-12-15 07:00:00"))]
        elif sql.lstrip().startswith("SELECT service, service_id"):
            self._rows = [("Laverie", 1), ("Automate CB 24/24", 2)]
        elif sql.lstrip().startswith("SELECT cpc.cp"):
            self._rows = [("83500", "83126", "LA SEYNE SUR MER")]
        else:
            self._rows = []
            self._one = None

    def fetchall(self):
        return self._rows

    def fetchone(self):
        return self._one


class ConnTraitement:
    def __init__(self):
        self.log_sql = []

    def cursor(self):
        return CurseurTraitement(self.log_sql)

    def transaction(self):
        class _Tx:
            def __enter__(self_inner):
                return None

            def __exit__(self_inner, *args):
                return False

        return _Tx()


def test_traiter_met_a_jour_station_connue_et_cloture_rupture():
    conn = ConnTraitement()
    bilan = ca.Bilan()
    rec = {
        "id": 99000001,
        "latitude": "43.1007",
        "longitude": "5.8788",
        "cp": "83500",
        "pop": "R",
        "adresse": "1 avenue de test",
        "ville": "La Seyne-sur-Mer",
        "fermeture": json.dumps({"@type": "T", "@debut": "2026-12-16 00:00:00", "@fin": "2026-12-20 00:00:00"}),
        "horaires": json.dumps({"jour": [{"@id": "1", "@nom": "Lundi", "@ferme": "1"}]}),
        "services": json.dumps({"service": ["Automate CB 24/24"]}),
        "prix": "[]",
        "rupture": "[]",
    }
    ca.traiter(conn, [rec], 10, bilan)
    sqls = "\n".join(s for s, _ in conn.log_sql)
    assert "ON CONFLICT (id_pdv) DO UPDATE" in sqls
    assert "ON CONFLICT (id_pdv, jour) DO UPDATE" in sqls
    assert "DELETE FROM station_service" in sqls
    assert "UPDATE rupture SET rupture_fin = now()" in sqls
    assert bilan.stations_creees == 0
    assert bilan.ruptures_cloturees == 1

