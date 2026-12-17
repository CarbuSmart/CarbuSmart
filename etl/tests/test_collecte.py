"""Tests de la collecte : idempotence, robustesse, traçabilité.

Base de test : TEST_DATABASE_URL (copie de datacarbu avec 02 + 06 appliqués).
"""
import json
import os
import sys
from datetime import datetime

import psycopg
import pytest
from decimal import Decimal
import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import collecte_api as ca  # noqa: E402

DSN = os.environ.get("TEST_DATABASE_URL", "host=/tmp/pgt dbname=datacarbu_test user=postgres")


def station(id_pdv, cp="83500", ville="La Seyne-sur-Mer", prix=None, rupture=None):
    return {
        "id": id_pdv, "latitude": "4310070", "longitude": "587880", "cp": cp, "pop": "R",
        "adresse": "1 avenue de test", "ville": ville,
        "horaires": json.dumps({"jour": [{"@id": "1", "@nom": "Lundi", "@ferme": "",
                                          "horaire": {"@ouverture": "07.00", "@fermeture": "20.00"}}]}),
        "services": json.dumps({"service": ["Laverie"]}),
        "prix": json.dumps(prix or []), "rupture": json.dumps(rupture or []),
    }


class FauxHttp:
    """Session HTTP simulée : renvoie la liste de réponses dans l'ordre."""

    def __init__(self, reponses):
        self.reponses = list(reponses)
        self.appels = 0

    def get(self, url, timeout, headers):
        self.appels += 1
        r = self.reponses.pop(0)
        if isinstance(r, Exception):
            raise r
        rep = requests.Response()
        rep.status_code = r[0]
        rep._content = json.dumps(r[1]).encode()
        return rep


@pytest.fixture()
def db():
    with psycopg.connect(DSN, autocommit=True) as c:
        c.execute("DELETE FROM prix WHERE id_pdv IN (99000001, 99000002)")
        c.execute("DELETE FROM rupture WHERE id_pdv IN (99000001, 99000002)")
        c.execute("DELETE FROM horaire WHERE id_pdv IN (99000001, 99000002)")
        c.execute("DELETE FROM station_service WHERE id_pdv IN (99000001, 99000002)")
        c.execute("DELETE FROM station WHERE id_pdv IN (99000001, 99000002)")
        c.execute("DELETE FROM station_inconnue WHERE id_pdv IN (99000003)")
        yield c


def journal(c, id_j):
    cols = ["statut", "lignes_recues", "prix_inseres", "prix_ignores", "stations_creees",
            "stations_inconnues", "lignes_en_erreur", "tentatives", "message_erreur", "duree_ms"]
    r = c.execute(f"SELECT {', '.join(cols)} FROM journal_collecte WHERE id_journal = %s", (id_j,)).fetchone()
    return dict(zip(cols, r))


P1 = [{"@nom": "Gazole", "@id": "1", "@maj": "2026-12-15 08:00:00", "@valeur": "1.699"}]


def test_idempotence_et_nouvelle_station(db):
    data = [station(99000001, prix=P1)]
    id1, st1 = ca.executer(DSN, session=FauxHttp([(200, data)]), pause=lambda s: None)
    j1 = journal(db, id1)
    assert st1 == "SUCCES" and j1["stations_creees"] == 1 and j1["prix_inseres"] == 1
    assert db.execute("SELECT statut FROM horaire WHERE id_pdv = 99000001").fetchone()[0] == "Ouvert"
    # Même flux rejoué : rien de nouveau
    id2, _ = ca.executer(DSN, session=FauxHttp([(200, data)]), pause=lambda s: None)
    j2 = journal(db, id2)
    assert j2["prix_inseres"] == 0 and j2["prix_ignores"] == 1 and j2["stations_creees"] == 0


def test_prix_inchange_avec_date_plus_recente_ignore(db):
    ca.executer(DSN, session=FauxHttp([(200, [station(99000001, prix=P1)])]), pause=lambda s: None)
    meme = [{"@nom": "Gazole", "@id": "1", "@maj": "2026-12-15 09:00:00", "@valeur": "1.699"}]
    id_, _ = ca.executer(DSN, session=FauxHttp([(200, [station(99000001, prix=meme)])]), pause=lambda s: None)
    assert journal(db, id_)["prix_inseres"] == 0
    change = [{"@nom": "Gazole", "@id": "1", "@maj": "2026-12-15 10:00:00", "@valeur": "1.719"}]
    id_, _ = ca.executer(DSN, session=FauxHttp([(200, [station(99000001, prix=change)])]), pause=lambda s: None)
    assert journal(db, id_)["prix_inseres"] == 1
    n = db.execute("SELECT count(*) FROM prix WHERE id_pdv = 99000001").fetchone()[0]
    assert n == 2


def test_commune_inconnue_mise_de_cote(db):
    data = [station(99000003, cp="99999", ville="Nulle Part", prix=P1), station(99000002, prix=P1)]
    id_, statut = ca.executer(DSN, session=FauxHttp([(200, data)]), pause=lambda s: None)
    j = journal(db, id_)
    assert statut == "PARTIEL" and j["stations_inconnues"] == 1 and j["prix_inseres"] == 1
    assert db.execute("SELECT motif FROM station_inconnue WHERE id_pdv = 99000003").fetchone()


def test_ligne_invalide_ne_bloque_pas(db):
    mauvais = station(99000001, prix=[{"@nom": "Gazole", "@id": "1", "@maj": "2026-12-15 08:00:00", "@valeur": "abc"}])
    data = [mauvais, station(99000002, prix=P1)]
    id_, statut = ca.executer(DSN, session=FauxHttp([(200, data)]), pause=lambda s: None)
    j = journal(db, id_)
    assert statut == "PARTIEL" and j["lignes_en_erreur"] == 1 and j["prix_inseres"] == 1
    assert "prix illisible" in j["message_erreur"]


def test_prix_aberrant_conserve(db):
    aberrant = [{"@nom": "Gazole", "@id": "1", "@maj": "2026-12-15 08:00:00", "@valeur": "7.5"}]
    ca.executer(DSN, session=FauxHttp([(200, [station(99000001, prix=aberrant)])]), pause=lambda s: None)
    assert db.execute("SELECT prix_carburant FROM prix WHERE id_pdv = 99000001").fetchone()[0] == Decimal("7.5")
    assert db.execute("SELECT count(*) FROM v_dernier_prix WHERE id_pdv = 99000001").fetchone()[0] == 0


def test_reprise_apres_erreurs_reseau(db):
    http = FauxHttp([requests.ConnectTimeout("délai dépassé"), (503, {}), (200, [station(99000001, prix=P1)])])
    attentes = []
    id_, statut = ca.executer(DSN, session=http, max_tentatives=3, pause=attentes.append)
    j = journal(db, id_)
    assert statut == "SUCCES" and j["tentatives"] == 3 and attentes == [5, 10]


def test_api_injoignable_trace_echec(db):
    http = FauxHttp([requests.ConnectionError("réseau coupé")] * 3)
    id_, statut = ca.executer(DSN, session=http, max_tentatives=3, pause=lambda s: None)
    j = journal(db, id_)
    assert statut == "ECHEC" and "injoignable" in j["message_erreur"] and j["duree_ms"] is not None


def test_payload_vide_marque_echec(db):
    id_, statut = ca.executer(DSN, session=FauxHttp([(200, {"results": []})]), pause=lambda s: None)
    j = journal(db, id_)
    assert statut == "ECHEC" and j["statut"] == "ECHEC"
    assert j["lignes_recues"] == 0 and "vide" in (j["message_erreur"] or "")


def test_rupture_puis_retour(db):
    rup = [{"@nom": "SP98", "@id": "6", "@debut": "2026-12-15 07:00:00", "@fin": "", "@type": "temporaire"}]
    ca.executer(DSN, session=FauxHttp([(200, [station(99000001, prix=P1, rupture=rup)])]), pause=lambda s: None)
    assert db.execute("SELECT count(*) FROM v_rupture_en_cours WHERE id_pdv = 99000001").fetchone()[0] == 1
    retour = P1 + [{"@nom": "SP98", "@id": "6", "@maj": "2026-12-15 12:00:00", "@valeur": "1.899"}]
    id_, _ = ca.executer(DSN, session=FauxHttp([(200, [station(99000001, prix=retour)])]), pause=lambda s: None)
    assert journal(db, id_)["statut"] == "SUCCES"
    assert db.execute("SELECT count(*) FROM v_rupture_en_cours WHERE id_pdv = 99000001").fetchone()[0] == 0


def test_station_connue_mise_a_jour_et_rupture_cloturee_sans_prix(db):
    rup = [{"@nom": "SP98", "@id": "6", "@debut": "2026-12-15 07:00:00", "@fin": "", "@type": "temporaire"}]
    ca.executer(DSN, session=FauxHttp([(200, [station(99000001, prix=P1, rupture=rup)])]), pause=lambda s: None)
    assert db.execute("SELECT count(*) FROM v_rupture_en_cours WHERE id_pdv = 99000001").fetchone()[0] == 1

    maj = station(99000001, prix=P1, rupture=[])
    maj["fermeture"] = json.dumps({"@type": "T", "@debut": "2026-12-16 00:00:00", "@fin": "2026-12-20 00:00:00"})
    maj["horaires"] = json.dumps({"jour": [{"@id": "1", "@nom": "Lundi", "@ferme": "1"}]})
    maj["services"] = json.dumps({"service": ["Automate CB 24/24"]})
    id_, statut = ca.executer(DSN, session=FauxHttp([(200, [maj])]), pause=lambda s: None)
    assert statut == "SUCCES" and journal(db, id_)["stations_creees"] == 0
    assert db.execute("SELECT fermeture_type FROM station WHERE id_pdv = 99000001").fetchone()[0] == "T"
    assert db.execute("SELECT statut FROM horaire WHERE id_pdv = 99000001 AND jour = 'Lundi'").fetchone()[0] == "Ferme"
    srvs = {r[0] for r in db.execute(
        "SELECT sv.service FROM station_service ss JOIN service sv USING (service_id) WHERE ss.id_pdv = 99000001"
    ).fetchall()}
    assert srvs == {"Automate CB 24/24"}
    assert db.execute("SELECT count(*) FROM v_rupture_en_cours WHERE id_pdv = 99000001").fetchone()[0] == 0


def test_verrou_empeche_deux_passages(db):
    with psycopg.connect(DSN, autocommit=True) as autre:
        autre.execute("SELECT pg_advisory_lock(%s)", (ca.VERROU_COLLECTE,))
        id_, statut = ca.executer(DSN, session=FauxHttp([(200, [])]), pause=lambda s: None)
        autre.execute("SELECT pg_advisory_unlock(%s)", (ca.VERROU_COLLECTE,))
    assert statut == "IGNOREE"


def test_echantillon_reel_api_v2(db):
    """Deux enregistrements réels du flux v2 (Var, 16/12/2026)."""
    with open(os.path.join(os.path.dirname(__file__), "fixtures", "api_v2_echantillon.json"), encoding="utf-8") as f:
        reponse = json.load(f)
    id_, statut = ca.executer(DSN, session=FauxHttp([(200, reponse)]), pause=lambda s: None)
    j = journal(db, id_)
    assert statut == "SUCCES" and j["lignes_recues"] == 2 and j["lignes_en_erreur"] == 0
    assert j["prix_inseres"] + j["prix_ignores"] == 8
    st = ca.analyser_station(reponse["results"][0])
    lignes = ca.horaires_vers_lignes(st["id_pdv"], st["horaires"])
    assert lignes[0][2:5] == ("Ouvert", "00:00", "23:59")
