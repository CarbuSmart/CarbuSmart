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
