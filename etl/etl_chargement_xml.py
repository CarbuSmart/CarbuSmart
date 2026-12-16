"""
ETL idempotent (XML officiel du ministère ou prix_carburants_S1_2026.csv) -> PostgreSQL 'datacarbu'.
Usage :
    python etape2_python/etl_chargement_xml.py
Fonctionnalités :
  - Détecte automatiquement un fichier XML officiel (*.xml) s'il est présent dans le workspace,
    sinon lit prix_carburants_S1_2026.csv en streaming par morceaux.
  - Applique le nettoyage et la normalisation 3NF (codes INSEE COG 2026, éclatement services/horaires,
    conservation des prix aberrants <= 0 ou > 5 avec journalisation, filtrage des ruptures < 1980).
  - Charge les données dans PostgreSQL via psycopg (COPY vers table temporaire + INSERT ... ON CONFLICT DO NOTHING).
  - Met à jour une ligne de traçabilité dans la table 'collecte' (idempotence garantie).
"""

import glob
import io
import logging
import os
import re
import time
import unicodedata
from datetime import datetime

import pandas as pd
import psycopg
from lxml import etree
from sqlalchemy import create_engine, text

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ETAPE2_DIR = os.path.dirname(os.path.abspath(__file__))
LOG_FILE = os.path.join(ETAPE2_DIR, "etl_chargement.log")

DB_HOST = os.environ.get("PGHOST", "localhost")
DB_PORT = os.environ.get("PGPORT", "5432")
DB_NAME = os.environ.get("PGDATABASE", "datacarbu")
DB_USER = os.environ.get("PGUSER", "admin_datacarbu")
DB_PASS = os.environ.get("PGPASSWORD", "")

COG_DIR = os.path.join(BASE_DIR, "cog_2026")
LP_FILE = os.path.join(BASE_DIR, "laposte_hexasmal.csv")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.FileHandler(LOG_FILE, encoding="utf-8"),
        logging.StreamHandler(),
    ],
)
log = logging.getLogger("etl_datacarbu")

MANUAL_STATION_COMMUNE = {
    10300004: "10362",
    14740001: "14098",
    18200011: "18091",
    19230001: "19011",
    20118001: "2A090",
    20200014: "2B353",
    22400010: "22093",
    25440002: "25330",
    26800009: "26252",
    27500003: "27107",
    27950001: "27554",
    29730005: "29072",
    34130006: "34154",
    38330005: "38431",
    44540002: "44180",  # SAINT MARS LA JAILLE -> Vallons-de-l'Erdre
    45300002: "45075",
    49070002: "49020",
    49123001: "49160",
    49420001: "49248",
    61130003: "61196",
    63700006: "63233",
    72301001: "72264",
    72700004: "72003",
    73260001: "73003",
    73260003: "73065",
    73300005: "73318",
    73500002: "73119",
    78940001: "78513",
    79110002: "79122",
    81800006: "81070",
    83330004: "83053",
    85260007: "85038",
    86700005: "86082",  # Couhe valence en poitou -> Valence-en-Poitou
    89420008: "89197",
    91100013: "91174",
    99999001: "75056",
}


def norm_name(s) -> str:
    if s is None or pd.isna(s):
        return ""
    s = str(s).strip().upper()
    s = "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")
    s = re.sub(r"\bCEDEX\b.*$", "", s)
    s = re.sub(r"[-'’_/.,()]+", " ", s)
    s = re.sub(r"\bST\b", "SAINT", s)
    s = re.sub(r"\bSTE\b", "SAINTE", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def cp_to_deps(cp: str) -> list[str]:
    if cp.startswith("97"):
        return [cp[:3]]
    if cp.startswith("20"):
        return ["2A", "2B"]
    return [cp[:2]]


def build_commune_resolver():
    """Construit l'index de rattachement station (cp, ville) -> id_commune COG 2026."""
    cog_com = pd.read_csv(os.path.join(COG_DIR, "v_commune_2026.csv"), dtype=str)
    cog_mvt = pd.read_csv(os.path.join(COG_DIR, "v_mvt_commune_2026.csv"), dtype=str)
    lp = pd.read_csv(LP_FILE, sep=";", encoding="latin1", dtype=str)

    cog_com_only = cog_com[cog_com["TYPECOM"] == "COM"].copy()
    cog_com_set = set(cog_com_only["COM"])
    cog_names = dict(zip(cog_com_only["COM"], cog_com_only["LIBELLE"]))
    arm_to_parent = dict(zip(cog_com[cog_com["TYPECOM"] == "ARM"]["COM"], cog_com[cog_com["TYPECOM"] == "ARM"]["COMPARENT"]))
    comd_to_parent = dict(zip(cog_com[cog_com["TYPECOM"].isin(["COMD", "COMA"])]["COM"], cog_com[cog_com["TYPECOM"].isin(["COMD", "COMA"])]["COMPARENT"]))

    mvt_sorted = cog_mvt.sort_values("DATE_EFF")
    old_to_new = {r["COM_AV"]: r["COM_AP"] for _, r in mvt_sorted.iterrows() if r["COM_AV"] and r["COM_AP"] and r["COM_AP"] in cog_com_set}

    def to_cog_com(code):
        if pd.isna(code):
            return None
        c = str(code).strip()
        if c in arm_to_parent:
            return arm_to_parent[c]
        if c in cog_com_set:
            return c
        if c in comd_to_parent and comd_to_parent[c] in cog_com_set:
            return comd_to_parent[c]
        return old_to_new.get(c)

    lp["id_commune"] = lp["#Code_commune_INSEE"].map(to_cog_com)
    lp_valid = lp.dropna(subset=["id_commune"]).copy()
    lp_valid["cp"] = lp_valid["Code_postal"].astype(str).str.strip().str.zfill(5)

    cp_name_map, cp_all_coms, dep_name_map = {}, {}, {}
    for _, r in lp_valid.iterrows():
        cp, c_cog = r["cp"], r["id_commune"]
        dep = c_cog[:3] if c_cog.startswith("97") else c_cog[:2]
        cp_all_coms.setdefault(cp, set()).add(c_cog)
        for col in ["Nom_de_la_commune", "Libellé_d_acheminement", "Ligne_5"]:
            nm = norm_name(r[col])
            if nm:
                cp_name_map.setdefault((cp, nm), set()).add(c_cog)
                dep_name_map.setdefault((dep, nm), set()).add(c_cog)

    com_to_cps = {}
    for cp, coms in cp_all_coms.items():
        for c in coms:
            com_to_cps.setdefault(c, set()).add(cp)

    for _, r in cog_com.iterrows():
        c_cog = to_cog_com(r["COM"])
        if not c_cog:
            continue
        dep = c_cog[:3] if c_cog.startswith("97") else c_cog[:2]
        for col in ["NCC", "LIBELLE"]:
            nm = norm_name(r[col])
            if nm:
                dep_name_map.setdefault((dep, nm), set()).add(c_cog)
                for cp in com_to_cps.get(c_cog, []):
                    cp_name_map.setdefault((cp, nm), set()).add(c_cog)

    for _, r in mvt_sorted.iterrows():
        c_cog = to_cog_com(r["COM_AP"])
        if not c_cog:
            continue
        dep = c_cog[:3] if c_cog.startswith("97") else c_cog[:2]
        for col in ["NCC_AV", "LIBELLE_AV"]:
            nm = norm_name(r[col])
            if nm:
                dep_name_map.setdefault((dep, nm), set()).add(c_cog)
                for cp in com_to_cps.get(c_cog, []):
                    cp_name_map.setdefault((cp, nm), set()).add(c_cog)

    def resolve(id_pdv: int, cp: str, ville: str) -> str:
        if id_pdv in MANUAL_STATION_COMMUNE:
            return MANUAL_STATION_COMMUNE[id_pdv]
        vn = norm_name(ville)
        cands = cp_name_map.get((cp, vn), set())
        if len(cands) == 1:
            return next(iter(cands))
        cp_cands = cp_all_coms.get(cp, set())
        if len(cp_cands) == 1:
            return next(iter(cp_cands))
        dep_cands = set()
        for d in cp_to_deps(cp):
            dep_cands |= dep_name_map.get((d, vn), set())
        if len(dep_cands) == 1:
            return next(iter(dep_cands))
        vn_ns = vn.replace(" ", "")
        matched = {
            c for c in cp_cands
            if norm_name(cog_names.get(c, "")) == vn
            or norm_name(cog_names.get(c, "")).replace(" ", "") == vn_ns
            or norm_name(cog_names.get(c, "")).startswith(vn + " ")
            or vn.startswith(norm_name(cog_names.get(c, "")) + " ")
        }
        if len(matched) == 1:
            return next(iter(matched))
        raise ValueError(f"Commune introuvable pour id_pdv={id_pdv}, cp={cp}, ville={ville!r}")

    return resolve


def parse_horaires_7_jours(id_pdv: int, horaires_str: str) -> list[tuple]:
    rows = []
    parts = [p.strip() for p in str(horaires_str).split(";")]
    if len(parts) != 7:
        return rows
    for part in parts:
        m = re.match(r"^(Lundi|Mardi|Mercredi|Jeudi|Vendredi|Samedi|Dimanche)\s*(.*)$", part)
        if not m:
            continue
        jour = m.group(1)
        rest = m.group(2).strip()
        if not rest:
            rows.append((id_pdv, jour, "Non renseigne", None, None, None, None))
        elif rest.lower() == "fermé":
            rows.append((id_pdv, jour, "Ferme", None, None, None, None))
        else:
            plages = [pl.strip() for pl in rest.split("/") if pl.strip()]
            o1 = f1 = o2 = f2 = None
            if len(plages) >= 1 and "-" in plages[0]:
                o1, f1 = [x.strip().replace(".", ":") for x in plages[0].split("-", 1)]
            if len(plages) >= 2 and "-" in plages[1]:
                o2, f2 = [x.strip().replace(".", ":") for x in plages[1].split("-", 1)]
            rows.append((id_pdv, jour, "Ouvert", o1, f1, o2, f2))
    return rows


def iter_xml_chunks(xml_path: str, chunk_size: int = 100_000):
    """Lecteur streaming lxml pour un fichier XML officiel du ministère (format PrixCarburants)."""
    days_fr = {"1": "Lundi", "2": "Mardi", "3": "Mercredi", "4": "Jeudi", "5": "Vendredi", "6": "Samedi", "7": "Dimanche"}
    rows = []
    context = etree.iterparse(xml_path, events=("end",), tag="pdv")
    for _, elem in context:
        id_pdv = elem.get("id", "")
        lat = elem.get("latitude", "")
        lon = elem.get("longitude", "")
        cp = elem.get("cp", "")
        pop = elem.get("pop", "N")
        adr = (elem.findtext("adresse") or "").strip()
        ville = (elem.findtext("ville") or "").strip()
        ferm = elem.find("fermeture")
        f_type = ferm.get("type", "") if ferm is not None else ""
        f_deb = ferm.get("debut", "") if ferm is not None else ""
        f_fin = ferm.get("fin", "") if ferm is not None else ""

        srvs = [s.text.strip() for s in elem.findall("services/service") if s.text and s.text.strip()]
        srv_str = " | ".join(srvs)

        hor_parts = []
        hor_elem = elem.find("horaires")
        jours_map = {}
        if hor_elem is not None:
            for j in hor_elem.findall("jour"):
                j_nom = j.get("nom") or days_fr.get(j.get("id", ""), "")
                if j.get("ferme") == "1":
                    jours_map[j_nom] = "fermé"
                else:
                    pl = [f"{p.get('ouverture','')}-{p.get('fermeture','')}" for p in j.findall("horaire") if p.get("ouverture") and p.get("fermeture")]
                    jours_map[j_nom] = "/".join(pl)
        for j_fr in ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]:
            val = jours_map.get(j_fr, "")
            hor_parts.append(f"{j_fr} {val}".strip())
        hor_str = " ; ".join(hor_parts)

        for p_el in elem.findall("prix"):
            val_str = p_el.get("valeur", "")
            rows.append({
                "id_pdv": id_pdv, "latitude": lat, "longitude": lon, "cp": cp, "pop": pop,
                "adresse": adr, "ville": ville, "horaires": hor_str, "services": srv_str,
                "fermeture_type": f_type, "fermeture_debut": f_deb, "fermeture_fin": f_fin,
                "type_enregistrement": "prix", "carburant_id": p_el.get("id", ""), "carburant": p_el.get("nom", ""),
                "date_maj": p_el.get("maj", ""), "prix": val_str,
                "rupture_debut": "", "rupture_fin": "", "rupture_type": "",
            })
        for r_el in elem.findall("rupture"):
            rows.append({
                "id_pdv": id_pdv, "latitude": lat, "longitude": lon, "cp": cp, "pop": pop,
                "adresse": adr, "ville": ville, "horaires": hor_str, "services": srv_str,
                "fermeture_type": f_type, "fermeture_debut": f_deb, "fermeture_fin": f_fin,
                "type_enregistrement": "rupture", "carburant_id": r_el.get("id", ""), "carburant": r_el.get("nom", ""),
                "date_maj": "", "prix": "",
                "rupture_debut": r_el.get("debut", ""), "rupture_fin": r_el.get("fin", ""), "rupture_type": r_el.get("type", ""),
            })
        elem.clear()
        if len(rows) >= chunk_size:
            yield pd.DataFrame(rows)
            rows = []
    if rows:
        yield pd.DataFrame(rows)


def detect_source_file() -> tuple[str, str]:
    xml_files = sorted(glob.glob(os.path.join(BASE_DIR, "*.xml")))
    if xml_files:
        return xml_files[0], "xml"
    csv_path = os.path.join(BASE_DIR, "prix_carburants_S1_2026.csv")
    if os.path.exists(csv_path):
        return csv_path, "csv"
    raise FileNotFoundError("Aucun fichier XML officiel ni prix_carburants_S1_2026.csv trouvé dans le workspace.")


def ensure_collecte_table(conn):
    with conn.cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS collecte (
                id_collecte SERIAL PRIMARY KEY,
                source_fichier VARCHAR(255) NOT NULL UNIQUE,
                date_derniere_execution TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                nb_executions INTEGER NOT NULL DEFAULT 1,
                nb_lignes_lues INTEGER NOT NULL,
                nb_stations_traitees INTEGER NOT NULL,
                nb_prix_inseres INTEGER NOT NULL,
                nb_ruptures_inserees INTEGER NOT NULL,
                nb_prix_aberrants INTEGER NOT NULL,
                nb_ruptures_filtrees INTEGER NOT NULL,
                statut VARCHAR(30) NOT NULL
            );
        """)
        cur.execute("""
            DO $$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reader_datacarbu') THEN
                    GRANT SELECT ON collecte TO reader_datacarbu;
                END IF;
            END $$;
        """)
    conn.commit()


def copy_insert_conflict(cur, table: str, cols: list[str], rows_iter, conflict_cols: list[str], tmp_name: str) -> int:
    """Charge rapidement un lot via COPY dans une table temporaire puis INSERT ... ON CONFLICT DO NOTHING."""
    col_list = ", ".join(cols)
    conf_list = ", ".join(conflict_cols)
    cur.execute(f"CREATE TEMP TABLE {tmp_name} (LIKE {table} INCLUDING DEFAULTS) ON COMMIT DROP")
    with cur.copy(f"COPY {tmp_name} ({col_list}) FROM STDIN") as cp:
        for r in rows_iter:
            cp.write_row(r)
    cur.execute(
        f"INSERT INTO {table} ({col_list}) SELECT {col_list} FROM {tmp_name} ON CONFLICT ({conf_list}) DO NOTHING"
    )
    return cur.rowcount


def main():
    t0 = time.time()
    source_path, source_kind = detect_source_file()
    source_name = os.path.basename(source_path)
    log.info(f"Démarrage ETL idempotent | source={source_name} ({source_kind.upper()})")

    # Vérification connexion SQLAlchemy + psycopg
    engine = create_engine(f"postgresql+psycopg://{DB_USER}:{DB_PASS}@{DB_HOST}:{DB_PORT}/{DB_NAME}")
    with engine.connect() as sa_conn:
        sa_conn.execute(text("SELECT 1"))
    log.info("Connexion PostgreSQL validée (SQLAlchemy + psycopg).")

    resolve_commune = build_commune_resolver()

    dsn = f"host={DB_HOST} port={DB_PORT} dbname={DB_NAME} user={DB_USER} password={DB_PASS}"
    with psycopg.connect(dsn) as conn:
        ensure_collecte_table(conn)

        # Chargement des catalogues existants (service, carburant, station)
        with conn.cursor() as cur:
            cur.execute("SELECT service, service_id FROM service")
            existing_services = dict(cur.fetchall())
            next_srv_id = (max(existing_services.values()) + 1) if existing_services else 1

            cur.execute("SELECT carburant_id, carburant FROM carburant")
            existing_carbs = dict(cur.fetchall())

            cur.execute("SELECT id_pdv FROM station")
            known_stations = {r[0] for r in cur.fetchall()}

        station_cache = {}
        horaire_batch = []
        station_service_batch = set()
        new_services = []
        new_carbs = []

        total_rows = 0
        total_prix_inseres = 0
        total_ruptures_inserees = 0
        total_prix_aberrants = 0
        total_ruptures_filtrees = 0

        if source_kind == "xml":
            chunk_iter = iter_xml_chunks(source_path, chunk_size=150_000)
        else:
            chunk_iter = pd.read_csv(source_path, chunksize=250_000, dtype=str, keep_default_na=False)

        for chunk_idx, chunk in enumerate(chunk_iter, start=1):
            total_rows += len(chunk)
            prix_batch = []
            rupture_batch = []
            new_stations_batch = []

            for row in chunk.itertuples(index=False):
                id_pdv = int(row.id_pdv)
                carb_id = int(row.carburant_id)
                carb_nom = row.carburant.strip()

                if carb_id not in existing_carbs:
                    existing_carbs[carb_id] = carb_nom
                    new_carbs.append((carb_id, carb_nom))

                if id_pdv not in station_cache:
                    cp = str(row.cp).strip().zfill(5)
                    id_commune = resolve_commune(id_pdv, cp, row.ville)
                    lat = float(row.latitude) if row.latitude != "" else None
                    lon = float(row.longitude) if row.longitude != "" else None
                    f_type = row.fermeture_type if row.fermeture_type in ("D", "T") else None
                    f_deb = row.fermeture_debut.replace("T", " ") if row.fermeture_debut else None
                    f_fin = row.fermeture_fin.replace("T", " ") if row.fermeture_fin else None
                    station_cache[id_pdv] = True

                    if id_pdv not in known_stations:
                        known_stations.add(id_pdv)
                        new_stations_batch.append((
                            id_pdv, row.adresse, cp, id_commune, row.pop,
                            lat, lon, f_type, f_deb, f_fin,
                        ))
                        horaire_batch.extend(parse_horaires_7_jours(id_pdv, row.horaires))

                    if row.services:
                        for srv in str(row.services).split("|"):
                            s_clean = srv.strip()
                            if not s_clean:
                                continue
                            if s_clean not in existing_services:
                                existing_services[s_clean] = next_srv_id
                                new_services.append((next_srv_id, s_clean))
                                next_srv_id += 1
                            station_service_batch.add((id_pdv, existing_services[s_clean]))

                if row.type_enregistrement == "prix":
                    p_val = float(row.prix)
                    dt_maj = row.date_maj.replace("T", " ")
                    if p_val <= 0 or p_val > 5:
                        total_prix_aberrants += 1
                        log.warning(f"Prix aberrant conservé : id_pdv={id_pdv}, carburant_id={carb_id}, date_maj={dt_maj}, prix={p_val}")
                    prix_batch.append((id_pdv, carb_id, dt_maj, p_val))
                elif row.type_enregistrement == "rupture":
                    rd = row.rupture_debut.replace("T", " ")
                    if not rd or rd < "1980-01-01":
                        total_ruptures_filtrees += 1
                        continue
                    rf = row.rupture_fin.replace("T", " ") if row.rupture_fin else None
                    rt = row.rupture_type if row.rupture_type in ("definitive", "temporaire") else None
                    rupture_batch.append((id_pdv, carb_id, rd, rf, rt))

            # Dédoublonnage intra-lot pour éviter toute collision dans une même transaction
            if prix_batch:
                prix_dedup = list({(r[0], r[1], r[2]): r for r in prix_batch}.values())
            else:
                prix_dedup = []

            if rupture_batch:
                rup_dedup = list({(r[0], r[1], r[2]): r for r in rupture_batch}.values())
            else:
                rup_dedup = []

            with conn.cursor() as cur:
                if new_carbs:
                    cur.executemany(
                        "INSERT INTO carburant (carburant_id, carburant) VALUES (%s, %s) ON CONFLICT (carburant_id) DO NOTHING",
                        new_carbs,
                    )
                    new_carbs.clear()

                if new_services:
                    cur.executemany(
                        "INSERT INTO service (service_id, service) VALUES (%s, %s) ON CONFLICT (service_id) DO NOTHING",
                        new_services,
                    )
                    new_services.clear()

                if new_stations_batch:
                    copy_insert_conflict(
                        cur,
                        "station",
                        ["id_pdv", "adresse", "cp", "id_commune", "type_implantation", "latitude", "longitude", "fermeture_type", "fermeture_debut", "fermeture_fin"],
                        new_stations_batch,
                        ["id_pdv"],
                        f"tmp_station_{chunk_idx}",
                    )

                if horaire_batch:
                    copy_insert_conflict(
                        cur,
                        "horaire",
                        ["id_pdv", "jour", "statut", "ouverture_1", "fermeture_1", "ouverture_2", "fermeture_2"],
                        horaire_batch,
                        ["id_pdv", "jour"],
                        f"tmp_horaire_{chunk_idx}",
                    )
                    horaire_batch.clear()

                if prix_dedup:
                    total_prix_inseres += copy_insert_conflict(
                        cur,
                        "prix",
                        ["id_pdv", "carburant_id", "date_maj", "prix_carburant"],
                        prix_dedup,
                        ["id_pdv", "carburant_id", "date_maj"],
                        f"tmp_prix_{chunk_idx}",
                    )

                if rup_dedup:
                    total_ruptures_inserees += copy_insert_conflict(
                        cur,
                        "rupture",
                        ["id_pdv", "carburant_id", "rupture_debut", "rupture_fin", "rupture_type"],
                        rup_dedup,
                        ["id_pdv", "carburant_id", "rupture_debut"],
                        f"tmp_rupture_{chunk_idx}",
                    )
            conn.commit()
            log.info(f"  Lot {chunk_idx} traité | total_lignes={total_rows:,} | prix_insérés={total_prix_inseres:,} | ruptures_insérées={total_ruptures_inserees:,}")

        # Insertion des station_service accumulés (avec ON CONFLICT DO NOTHING)
        if station_service_batch:
            with conn.cursor() as cur:
                ss_ins = copy_insert_conflict(
                    cur,
                    "station_service",
                    ["id_pdv", "service_id"],
                    sorted(station_service_batch),
                    ["id_pdv", "service_id"],
                    "tmp_station_service_all",
                )
            conn.commit()
            log.info(f"  station_service insérés (nouveaux) : {ss_ins:,}")

        # Mise à jour idempotente de la table de traçabilité 'collecte'
        with conn.cursor() as cur:
            cur.execute("""
                INSERT INTO collecte (
                    source_fichier, date_derniere_execution, nb_executions,
                    nb_lignes_lues, nb_stations_traitees, nb_prix_inseres,
                    nb_ruptures_inserees, nb_prix_aberrants, nb_ruptures_filtrees, statut
                )
                VALUES (%s, CURRENT_TIMESTAMP, 1, %s, %s, %s, %s, %s, %s, 'SUCCES')
                ON CONFLICT (source_fichier) DO UPDATE SET
                    date_derniere_execution = CURRENT_TIMESTAMP,
                    nb_executions = collecte.nb_executions + 1,
                    nb_lignes_lues = EXCLUDED.nb_lignes_lues,
                    nb_stations_traitees = EXCLUDED.nb_stations_traitees,
                    nb_prix_inseres = EXCLUDED.nb_prix_inseres,
                    nb_ruptures_inserees = EXCLUDED.nb_ruptures_inserees,
                    nb_prix_aberrants = EXCLUDED.nb_prix_aberrants,
                    nb_ruptures_filtrees = EXCLUDED.nb_ruptures_filtrees,
                    statut = 'SUCCES'
                RETURNING id_collecte, nb_executions, date_derniere_execution;
            """, (
                source_name, total_rows, len(station_cache), total_prix_inseres,
                total_ruptures_inserees, total_prix_aberrants, total_ruptures_filtrees,
            ))
            col_row = cur.fetchone()
        conn.commit()

    elapsed = time.time() - t0
    log.info(
        f"ETL terminé en {elapsed:.1f}s | lignes_lues={total_rows:,} | stations={len(station_cache):,} | "
        f"prix_insérés={total_prix_inseres:,} | ruptures_insérées={total_ruptures_inserees:,} | "
        f"prix_aberrants={total_prix_aberrants} | ruptures_filtrées={total_ruptures_filtrees} | "
        f"collecte(id={col_row[0]}, nb_executions={col_row[1]})"
    )


if __name__ == "__main__":
    main()
