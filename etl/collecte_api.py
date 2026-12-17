"""Collecte automatisée des prix carburants (E01, UJ-3).

Interroge le flux instantané v2 de data.economie.gouv.fr et alimente la base 3NF.

- Idempotente : un prix n'est inséré que s'il diffère du dernier relevé connu de la
  station pour ce carburant ; la clé (id_pdv, carburant_id, date_maj) protège en plus
  par ON CONFLICT DO NOTHING.
- Robuste : délais d'attente, nouvelles tentatives avec attente croissante, traitement
  ligne par ligne (une ligne invalide est comptée, jamais bloquante), stations ou
  communes inconnues mises de côté dans station_inconnue, verrou pour éviter deux
  passages simultanés.
- Tracée : chaque exécution écrit une ligne dans journal_collecte (date, durée, lignes
  reçues, insérées, ignorées, statut, message d'erreur).

Usage (tâche planifiée Coolify, toutes les 30 min) :
    python etl/collecte_api.py
Variables : DATABASE_URL, COLLECTE_URL, HTTP_TIMEOUT, MAX_TENTATIVES.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import time
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Callable, Iterable

import psycopg
import requests

URL_PAR_DEFAUT = (
    "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/"
    "prix-des-carburants-en-france-flux-instantane-v2/exports/json"
)
VERROU_COLLECTE = 727001  # identifiant du verrou consultatif PostgreSQL
CARBURANTS = {"Gazole": 1, "SP95": 2, "E85": 3, "GPLc": 4, "E10": 5, "SP98": 6}
JOURS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]

log = logging.getLogger("collecte_api")


@dataclass
class Bilan:
    """Compteurs d'une exécution, recopiés dans journal_collecte."""

    lignes_recues: int = 0
    prix_inseres: int = 0
    prix_ignores: int = 0
    ruptures_inserees: int = 0
    ruptures_cloturees: int = 0
    stations_creees: int = 0
    stations_inconnues: int = 0
    lignes_en_erreur: int = 0
    tentatives: int = 0
    erreurs: list[str] = field(default_factory=list)

    def statut(self) -> str:
        if self.lignes_recues == 0:
            return "ECHEC"
        return "PARTIEL" if (self.lignes_en_erreur or self.stations_inconnues) else "SUCCES"

    def message(self) -> str | None:
        if not self.erreurs:
            return None
        extrait = "; ".join(self.erreurs[:10])
        reste = len(self.erreurs) - 10
        return extrait + (f" (+{reste} autres)" if reste > 0 else "")


def telecharger(url: str, timeout: float, max_tentatives: int, bilan: Bilan,
                session: requests.Session | None = None, pause: Callable[[float], None] = time.sleep) -> list[dict]:
    """Télécharge le flux JSON avec nouvelles tentatives (attente 5 s, 10 s, 20 s…)."""
    http = session or requests.Session()
    derniere_erreur: Exception | None = None
    for essai in range(1, max_tentatives + 1):
        bilan.tentatives = essai
        try:
            reponse = http.get(url, timeout=timeout, headers={"User-Agent": "CarbuSmart-collecte/1.0"})
            if reponse.status_code >= 500 or reponse.status_code == 429:
                raise requests.HTTPError(f"HTTP {reponse.status_code}")
            reponse.raise_for_status()
            donnees = reponse.json()
            if isinstance(donnees, dict) and "results" in donnees:
                donnees = donnees["results"]
            if not isinstance(donnees, list):
                raise ValueError("réponse inattendue : une liste de stations était attendue")
            return donnees
        except (requests.RequestException, ValueError) as exc:
            derniere_erreur = exc
            log.warning("Tentative %s/%s échouée : %s", essai, max_tentatives, exc)
            if essai < max_tentatives:
                pause(5 * 2 ** (essai - 1))
    raise RuntimeError(f"API injoignable après {max_tentatives} tentatives : {derniere_erreur}")


def normaliser_nom(texte: str | None) -> str:
    """Nom de commune comparable : majuscules, sans accents, tirets ni CEDEX."""
    if not texte:
        return ""
    t = unicodedata.normalize("NFD", str(texte).upper())
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    t = re.sub(r"\bCEDEX\b.*$", "", t)
    t = re.sub(r"[-'’_/.,()]+", " ", t)
    t = re.sub(r"\bST\b", "SAINT", t)
    t = re.sub(r"\bSTE\b", "SAINTE", t)
    return re.sub(r"\s+", " ", t).strip()


def lire_json(valeur: Any) -> Any:
    """Les champs prix, rupture, horaires et services arrivent sous forme de texte JSON."""
    if valeur in (None, ""):
        return None
    if isinstance(valeur, (list, dict)):
        return valeur
    try:
        return json.loads(valeur)
    except (TypeError, json.JSONDecodeError):
        return None


def en_date(texte: str | None) -> datetime | None:
    if not texte:
        return None
    return datetime.fromisoformat(str(texte).replace("T", " ")[:19])


def analyser_station(rec: dict) -> dict:
    """Transforme un enregistrement de l'API en structure exploitable (lève ValueError si invalide)."""
    id_pdv = int(rec["id"])
    cp = str(rec.get("cp") or "").strip().zfill(5)
    if not re.fullmatch(r"\d{5}|2[AB]\d{3}", cp):
        raise ValueError(f"code postal invalide {cp!r}")
    prix = []
    for p in lire_json(rec.get("prix")) or []:
        nom = p.get("@nom")
        if nom not in CARBURANTS:
            continue
        try:
            valeur = Decimal(str(p.get("@valeur")))
        except InvalidOperation as exc:
            raise ValueError(f"prix illisible {p.get('@valeur')!r}") from exc
        prix.append((CARBURANTS[nom], en_date(p.get("@maj")), valeur))
    ruptures = []
    for r in lire_json(rec.get("rupture")) or []:
        nom = r.get("@nom")
        debut = en_date(r.get("@debut"))
        if nom not in CARBURANTS or debut is None or debut.year < 1980:
            continue
        type_r = r.get("@type") if r.get("@type") in ("definitive", "temporaire") else None
        ruptures.append((CARBURANTS[nom], debut, en_date(r.get("@fin")), type_r))
    def coord(v):
        return float(v) if v not in (None, "") else None
    pop = rec.get("pop") if rec.get("pop") in ("A", "R", "N") else "R"
    return {
        "id_pdv": id_pdv, "cp": cp, "ville": rec.get("ville"), "adresse": (rec.get("adresse") or "").strip()[:150],
        "pop": pop, "lat": coord(rec.get("latitude")), "lon": coord(rec.get("longitude")),
        "prix": prix, "ruptures": ruptures,
        "horaires": lire_json(rec.get("horaires")), "services": (lire_json(rec.get("services")) or {}).get("service") or [],
    }


def horaires_vers_lignes(id_pdv: int, horaires: dict | None) -> list[tuple]:
    """Convertit le bloc horaires de l'API en lignes de la table horaire."""
    lignes = []
    jours = (horaires or {}).get("jour") or []
    if isinstance(jours, dict):
        jours = [jours]
    vus = set()
    for j in jours:
        nom = j.get("@nom")
        if nom not in JOURS or nom in vus:
            continue
        vus.add(nom)
        if j.get("@ferme") == "1":
            lignes.append((id_pdv, nom, "Ferme", None, None, None, None))
            continue
        plages = j.get("horaire") or []
        if isinstance(plages, dict):
            plages = [plages]
        h = [(p.get("@ouverture", "").replace(".", ":"), p.get("@fermeture", "").replace(".", ":")) for p in plages]
        h = [x for x in h if x[0] and x[1]]
        if len(h) == 1 and h[0][0] == h[0][1] == "00:00":  # l'API code "ouvert 24 h/24" par 00.00-00.00
            h = [("00:00", "23:59")]
        if not h:
            lignes.append((id_pdv, nom, "Non renseigne", None, None, None, None))
        else:
            o2, f2 = h[1] if len(h) > 1 else (None, None)
            lignes.append((id_pdv, nom, "Ouvert", h[0][0], h[0][1], o2, f2))
    return lignes


class Referentiel:
    """Index des communes par code postal et nom, chargé une fois par exécution."""

    def __init__(self, cur: psycopg.Cursor):
        cur.execute("SELECT cpc.cp, c.id_commune, c.ville FROM code_postal_commune cpc JOIN commune c USING (id_commune)")
        self.par_cp: dict[str, list[tuple[str, str]]] = {}
        for cp, id_commune, ville in cur.fetchall():
            self.par_cp.setdefault(cp.strip(), []).append((id_commune, normaliser_nom(ville)))

    def commune(self, cp: str, ville: str | None) -> str | None:
        candidats = self.par_cp.get(cp, [])
        if len(candidats) == 1:
            return candidats[0][0]
        nom = normaliser_nom(ville)
        exacts = {c for c, n in candidats if n == nom or n.replace(" ", "") == nom.replace(" ", "")}
        if len(exacts) == 1:
            return exacts.pop()
        return None


def traiter(conn: psycopg.Connection, enregistrements: Iterable[dict], id_journal: int, bilan: Bilan) -> None:
    """Insère les nouveautés en base, une station à la fois (une erreur n'arrête rien)."""
    with conn.cursor() as cur:
        ref = Referentiel(cur)
        cur.execute("SELECT id_pdv FROM station")
        connues = {r[0] for r in cur.fetchall()}
        cur.execute("""SELECT DISTINCT ON (id_pdv, carburant_id) id_pdv, carburant_id, prix_carburant, date_maj
                       FROM prix ORDER BY id_pdv, carburant_id, date_maj DESC""")
        derniers = {(r[0], r[1]): (r[2], r[3]) for r in cur.fetchall()}
        cur.execute("SELECT id_pdv, carburant_id, rupture_debut FROM rupture WHERE rupture_fin IS NULL")
        ouvertes = {(r[0], r[1]): r[2] for r in cur.fetchall()}
        cur.execute("SELECT service, service_id FROM service")
        services = dict(cur.fetchall())

    for rec in enregistrements:
        bilan.lignes_recues += 1
        try:
            st = analyser_station(rec)
        except (KeyError, ValueError, TypeError) as exc:
            bilan.lignes_en_erreur += 1
            bilan.erreurs.append(f"station {rec.get('id')}: {exc}")
            continue
        try:
            with conn.transaction():
                with conn.cursor() as cur:
                    if st["id_pdv"] not in connues:
                        id_commune = ref.commune(st["cp"], st["ville"])
                        if id_commune is None:
                            cur.execute("""INSERT INTO station_inconnue (id_pdv, cp, ville, adresse, motif)
                                           VALUES (%s, %s, %s, %s, %s)
                                           ON CONFLICT (id_pdv) DO UPDATE SET derniere_vue = now(),
                                                nb_vues = station_inconnue.nb_vues + 1""",
                                        (st["id_pdv"], st["cp"], (st["ville"] or "")[:100], st["adresse"],
                                         "commune introuvable pour ce code postal et ce nom"))
                            bilan.stations_inconnues += 1
                            bilan.prix_ignores += len(st["prix"])
                            continue
                        cur.execute("""INSERT INTO station (id_pdv, adresse, cp, id_commune, type_implantation, latitude, longitude)
                                       VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id_pdv) DO NOTHING""",
                                    (st["id_pdv"], st["adresse"] or "Adresse non renseignée", st["cp"], id_commune,
                                     st["pop"], st["lat"], st["lon"]))
                        for ligne in horaires_vers_lignes(st["id_pdv"], st["horaires"]):
                            cur.execute("""INSERT INTO horaire VALUES (%s, %s, %s, %s, %s, %s, %s)
                                           ON CONFLICT (id_pdv, jour) DO NOTHING""", ligne)
                        for nom in st["services"]:
                            sid = services.get(nom)
                            if sid is None:
                                cur.execute("SELECT COALESCE(MAX(service_id), 0) + 1 FROM service")
                                sid = cur.fetchone()[0]
                                cur.execute("INSERT INTO service VALUES (%s, %s) ON CONFLICT DO NOTHING", (sid, nom[:100]))
                                services[nom] = sid
                            cur.execute("INSERT INTO station_service VALUES (%s, %s) ON CONFLICT DO NOTHING", (st["id_pdv"], sid))
                        connues.add(st["id_pdv"])
                        bilan.stations_creees += 1

                    for carb, date_maj, valeur in st["prix"]:
                        precedent = derniers.get((st["id_pdv"], carb))
                        if date_maj is None or (precedent and (precedent[0] == valeur or precedent[1] >= date_maj)):
                            bilan.prix_ignores += 1
                            continue
                        cur.execute("""INSERT INTO prix (id_pdv, carburant_id, date_maj, prix_carburant, id_journal)
                                       VALUES (%s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                                    (st["id_pdv"], carb, date_maj, valeur, id_journal))
                        if cur.rowcount:
                            bilan.prix_inseres += 1
                            derniers[(st["id_pdv"], carb)] = (valeur, date_maj)
                        else:
                            bilan.prix_ignores += 1

                    en_rupture = set()
                    for carb, debut, fin, type_r in st["ruptures"]:
                        en_rupture.add(carb)
                        cur.execute("""INSERT INTO rupture VALUES (%s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                                    (st["id_pdv"], carb, debut, fin, type_r))
                        bilan.ruptures_inserees += cur.rowcount
                        if fin is None:
                            ouvertes[(st["id_pdv"], carb)] = debut
                    # Une rupture ouverte en base qui n'apparaît plus et dont le carburant a de nouveau un prix est terminée
                    avec_prix = {c for c, _, _ in st["prix"]}
                    for carb in avec_prix - en_rupture:
                        debut = ouvertes.pop((st["id_pdv"], carb), None)
                        if debut is not None:
                            cur.execute("""UPDATE rupture SET rupture_fin = now()
                                           WHERE id_pdv = %s AND carburant_id = %s AND rupture_debut = %s AND rupture_fin IS NULL""",
                                        (st["id_pdv"], carb, debut))
                            bilan.ruptures_cloturees += cur.rowcount
        except psycopg.Error as exc:
            bilan.lignes_en_erreur += 1
            bilan.erreurs.append(f"station {st['id_pdv']}: {exc.__class__.__name__}: {str(exc).splitlines()[0]}")


def executer(dsn: str, url: str = URL_PAR_DEFAUT, timeout: float = 60, max_tentatives: int = 3,
             session: requests.Session | None = None, pause: Callable[[float], None] = time.sleep) -> tuple[int, str]:
    """Un passage complet. Retourne (id_journal, statut). Ne lève jamais d'exception."""
    t0 = time.monotonic()
    bilan = Bilan()
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute("SET statement_timeout = '120s'")
        id_journal = conn.execute("INSERT INTO journal_collecte (source) VALUES (%s) RETURNING id_journal",
                                  (url,)).fetchone()[0]
        statut, message = "ECHEC", None
        verrou = conn.execute("SELECT pg_try_advisory_lock(%s)", (VERROU_COLLECTE,)).fetchone()[0]
        try:
            if not verrou:
                statut, message = "IGNOREE", "une autre collecte est déjà en cours"
            else:
                donnees = telecharger(url, timeout, max_tentatives, bilan, session, pause)
                if not donnees:
                    statut, message = "ECHEC", "aucune station reçue de l'API (payload vide)"
                else:
                    traiter(conn, donnees, id_journal, bilan)
                    statut, message = bilan.statut(), bilan.message()
        except Exception as exc:  # noqa: BLE001 - toute erreur est tracée, jamais propagée
            statut, message = "ECHEC", f"{exc.__class__.__name__}: {exc}"
            log.exception("Collecte en échec")
        finally:
            if verrou:
                conn.execute("SELECT pg_advisory_unlock(%s)", (VERROU_COLLECTE,))
            duree = int((time.monotonic() - t0) * 1000)
            conn.execute("""UPDATE journal_collecte SET fin = now(), duree_ms = %s, tentatives = %s, lignes_recues = %s,
                              prix_inseres = %s, prix_ignores = %s, ruptures_inserees = %s, ruptures_cloturees = %s,
                              stations_creees = %s, stations_inconnues = %s, lignes_en_erreur = %s,
                              statut = %s, message_erreur = %s WHERE id_journal = %s""",
                         (duree, bilan.tentatives, bilan.lignes_recues, bilan.prix_inseres, bilan.prix_ignores,
                          bilan.ruptures_inserees, bilan.ruptures_cloturees, bilan.stations_creees,
                          bilan.stations_inconnues, bilan.lignes_en_erreur, statut, message, id_journal))
    log.info("Collecte %s : %s | reçues=%s insérées=%s ignorées=%s inconnues=%s erreurs=%s (%s ms)",
             id_journal, statut, bilan.lignes_recues, bilan.prix_inseres, bilan.prix_ignores,
             bilan.stations_inconnues, bilan.lignes_en_erreur, duree)
    return id_journal, statut


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        log.error("DATABASE_URL manquante")
        return 2
    executer(dsn, os.environ.get("COLLECTE_URL", URL_PAR_DEFAUT),
             float(os.environ.get("HTTP_TIMEOUT", "60")), int(os.environ.get("MAX_TENTATIVES", "3")))
    return 0  # le statut est dans journal_collecte ; un échec ne doit pas bloquer les passages suivants


if __name__ == "__main__":
    sys.exit(main())
