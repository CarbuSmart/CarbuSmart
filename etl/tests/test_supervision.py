"""Tests de la supervision : plateforme muette, collecte en échec, coût LLM, pas d'alerte en double."""
import os
import sys
from datetime import datetime, timedelta, timezone

import psycopg
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import supervision as sv  # noqa: E402

DSN = os.environ.get("TEST_DATABASE_URL", "host=/tmp/pgt dbname=datacarbu_test user=postgres")
MAINTENANT = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)


class Reponse:
    def __init__(self, code):
        self.status_code = code


class FauxHttp:
    def __init__(self, codes):
        self.codes = codes
        self.envois = []

    def get(self, url, timeout):
        c = self.codes.get(url, 200)
        if c is None:
            raise ConnectionError("injoignable")
        return Reponse(c)

    def post(self, url, data, headers, timeout):
        self.envois.append(data.decode())


@pytest.fixture
def db():
    conn = psycopg.connect(DSN)
    with conn.cursor() as cur:
        cur.execute("CREATE TEMP TABLE journal_collecte (LIKE public.journal_collecte INCLUDING ALL)")
        cur.execute("CREATE TEMP TABLE supervision_alerte (cle TEXT PRIMARY KEY, derniere TIMESTAMPTZ NOT NULL, message TEXT NOT NULL)")
    yield conn
    conn.rollback()
    conn.close()


def passage(conn, statut, il_y_a_min):
    t = MAINTENANT - timedelta(minutes=il_y_a_min)
    with conn.cursor() as cur:
        cur.execute("INSERT INTO journal_collecte (source, debut, fin, statut) VALUES ('test', %s, %s, %s)", (t, t, statut))


def test_tout_va_bien_aucune_alerte(db):
    passage(db, "SUCCES", 20)
    http = FauxHttp({})
    assert sv.executer(db, ["https://site/api/sante"], "https://webhook", MAINTENANT, http) == []
    assert http.envois == []


def test_plateforme_muette_alerte(db):
    passage(db, "SUCCES", 20)
    http = FauxHttp({"https://site/api/sante": 503, "https://agents/sante": None})
    alertes = sv.executer(db, ["https://site/api/sante", "https://agents/sante"], "https://webhook", MAINTENANT, http)
    assert {c for c, _ in alertes} == {"url:https://site/api/sante", "url:https://agents/sante"}
    texte = __import__("json").loads(http.envois[0])["text"]
    assert "503" in texte and "ne répond pas" in texte


def test_trois_echecs_de_suite_alerte(db):
    passage(db, "SUCCES", 100)
    for m in (60, 30, 5):
        passage(db, "ECHEC", m)
    cles = {c for c, _ in sv.executer(db, [], None, MAINTENANT, FauxHttp({}))}
    assert cles == {"collecte:echecs", "collecte:retard"}


def test_deux_echecs_seulement_pas_d_alerte_echecs(db):
    passage(db, "SUCCES", 40)
    passage(db, "ECHEC", 30)
    passage(db, "ECHEC", 5)
    assert sv.executer(db, [], None, MAINTENANT, FauxHttp({})) == []


def test_pas_de_rappel_avant_une_heure_puis_rappel(db):
    for m in (60, 30, 5):
        passage(db, "ECHEC", m)
    http = FauxHttp({})
    assert sv.executer(db, [], "https://webhook", MAINTENANT, http)
    assert sv.executer(db, [], "https://webhook", MAINTENANT + timedelta(minutes=10), http) == []
    assert sv.executer(db, [], "https://webhook", MAINTENANT + timedelta(minutes=61), http)
    assert len(http.envois) == 2


def test_cout_du_jour_au_dessus_du_seuil(db, monkeypatch):
    passage(db, "SUCCES", 10)
    with db.cursor() as cur:
        cur.execute("SELECT to_regclass('mastra.cout_appel') IS NOT NULL")
        if not cur.fetchone()[0]:
            pytest.skip("schéma mastra absent")
        cur.execute("INSERT INTO mastra.cout_appel (agent, mode, cout_eur) VALUES ('test-supervision', 'test', 9999)")
    monkeypatch.setenv("SEUIL_COUT_JOUR_EUR", "1.5")
    alertes = sv.verifier_cout(db, 1.5)
    assert alertes and alertes[0][0] == "cout:jour"
