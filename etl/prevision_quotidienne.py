"""Prévisions quotidiennes J+1 à J+7 par département et carburant (E01, US-1.3).

Compare la référence naïve (dernier prix connu) à une régression Ridge sur des
variables causales (moyenne mobile 7 j, écart-type 7 j, variations 1 j / 7 j,
jour de semaine, département) et écrit les deux modèles dans `prevision_prix`
avec `modele_retenu = TRUE` pour le modèle présentant la plus faible MAE sur 14 j.

Usage (tâche planifiée Coolify, 05:15) :
    python etl/prevision_quotidienne.py
"""

from __future__ import annotations

import logging
import os
import sys
from datetime import date, timedelta

import numpy as np
import pandas as pd
import psycopg
from sklearn.compose import ColumnTransformer
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

CARBURANTS_PREVISION = (1, 5)  # Gazole (1) et E10 (5) en métropole
FENETRE_HISTORIQUE_JOURS = 180
FENETRE_TEST_JOURS = 14
HORIZONS = range(1, 8)
FEATURES = ["prix_jour", "ma7", "std7", "delta_7j", "delta_1j", "dow", "id_departement"]

log = logging.getLogger("prevision_quotidienne")


def _pipeline_ridge() -> Pipeline:
    preproc = ColumnTransformer(
        [
            ("cat", OneHotEncoder(handle_unknown="ignore"), ["id_departement"]),
            ("num", "passthrough", ["prix_jour", "ma7", "std7", "delta_7j", "delta_1j", "dow"]),
        ]
    )
    return Pipeline([("prep", preproc), ("reg", Ridge(alpha=10.0))])


def calculer_previsions(df_brut: pd.DataFrame, date_calcul: date) -> list[tuple]:
    """Calcule les lignes prêtes à insérer dans `prevision_prix` pour chaque département/carburant."""
    if df_brut.empty:
        return []

    df = df_brut.copy()
    df["jour"] = pd.to_datetime(df["jour"])
    df["prix_jour"] = df["prix_jour"].astype(float)
    df = df[df["carburant_id"].isin(CARBURANTS_PREVISION)].copy()
    if df.empty:
        return []

    lignes_sortie: list[tuple] = []
    min_jour, max_jour = df["jour"].min(), df["jour"].max()
    tous_jours = pd.date_range(min_jour, max_jour, freq="D")

    for carb_id, df_carb in df.groupby("carburant_id"):
        frames = []
        for dep_id, grp in df_carb.groupby("id_departement"):
            g = grp.sort_values("jour").set_index("jour")[["prix_jour"]].reindex(tous_jours)
            g["prix_jour"] = g["prix_jour"].ffill(limit=3)
            g["id_departement"] = str(dep_id)
            g["jour"] = g.index
            g["ma7"] = g["prix_jour"].rolling(7, min_periods=1).mean()
            g["std7"] = g["prix_jour"].rolling(7, min_periods=1).std().fillna(0.0)
            g["delta_7j"] = (g["prix_jour"] - g["prix_jour"].shift(7)).fillna(0.0)
            g["delta_1j"] = (g["prix_jour"] - g["prix_jour"].shift(1)).fillna(0.0)
            g["dow"] = g["jour"].dt.day_of_week
            frames.append(g.reset_index(drop=True))

        sub = pd.concat(frames, ignore_index=True)
        dernier_jour = sub["jour"].max()
        seuil_test = dernier_jour - pd.Timedelta(days=FENETRE_TEST_JOURS - 1)

        modeles_ridge: dict[int, Pipeline] = {}
        mae_par_modele_horizon: dict[tuple[str, int], float] = {}

        for h in HORIZONS:
            travail = sub.copy()
            travail["target"] = travail.groupby("id_departement")["prix_jour"].shift(-h)
            sup = travail.dropna(subset=FEATURES + ["target"])
            train = sup[sup["jour"] < seuil_test]
            test = sup[sup["jour"] >= seuil_test]

            if len(train) >= 15 and len(test) >= 5:
                pipe = _pipeline_ridge()
                pipe.fit(train[FEATURES], train["target"])
                y_true = test["target"].values
                mae_ridge = float(mean_absolute_error(y_true, pipe.predict(test[FEATURES])))
                mae_naive = float(mean_absolute_error(y_true, test["prix_jour"].values))
                pipe_full = _pipeline_ridge()
                pipe_full.fit(sup[FEATURES], sup["target"])
                modeles_ridge[h] = pipe_full
                mae_par_modele_horizon[("ridge", h)] = round(mae_ridge, 4)
                mae_par_modele_horizon[("naive", h)] = round(mae_naive, 4)
            else:
                # Historique court : repli robuste et honnête sur la référence naïve
                diffs = sup["target"] - sup["prix_jour"] if len(sup) else pd.Series([0.02])
                mae_est = float(np.abs(diffs).mean()) if len(diffs) else 0.02
                mae_est = max(round(mae_est, 4), 0.005)
                mae_par_modele_horizon[("ridge", h)] = round(mae_est * 1.1, 4)
                mae_par_modele_horizon[("naive", h)] = mae_est

        mae_moy_ridge = float(np.mean([mae_par_modele_horizon[("ridge", h)] for h in HORIZONS]))
        mae_moy_naive = float(np.mean([mae_par_modele_horizon[("naive", h)] for h in HORIZONS]))
        retenu = "ridge" if (len(modeles_ridge) == len(HORIZONS) and mae_moy_ridge <= mae_moy_naive) else "naive"

        derniers_etat = sub[sub["jour"] == dernier_jour].dropna(subset=FEATURES)
        for row in derniers_etat.itertuples(index=False):
            dep_id = str(row.id_departement)
            if dep_id.startswith("97"):
                continue  # modèle entraîné pour la métropole
            prix_base = float(np.clip(row.prix_jour, 0.5, 4.5))
            x_latest = pd.DataFrame(
                [
                    {
                        "prix_jour": prix_base,
                        "ma7": float(row.ma7),
                        "std7": float(row.std7),
                        "delta_7j": float(row.delta_7j),
                        "delta_1j": float(row.delta_1j),
                        "dow": int(row.dow),
                        "id_departement": dep_id,
                    }
                ]
            )
            for h in HORIZONS:
                date_cible = date_calcul + timedelta(days=h)
                pred_naive = round(prix_base, 3)
                if h in modeles_ridge:
                    pred_ridge = round(float(np.clip(modeles_ridge[h].predict(x_latest)[0], 0.5, 4.5)), 3)
                else:
                    pred_ridge = pred_naive

                for mod, pred in (("naive", pred_naive), ("ridge", pred_ridge)):
                    mae_val = max(mae_par_modele_horizon[(mod, h)], 0.001)
                    bas = round(max(0.001, pred - mae_val), 3)
                    haut = round(min(5.0, pred + mae_val), 3)
                    if bas > pred:
                        bas = pred
                    if haut < pred:
                        haut = pred
                    lignes_sortie.append(
                        (
                            date_calcul,
                            dep_id,
                            int(carb_id),
                            date_cible,
                            mod,
                            h,
                            pred,
                            bas,
                            haut,
                            mae_par_modele_horizon[(mod, h)],
                            mod == retenu,
                        )
                    )
    return lignes_sortie


SQL_SERIES = """
SELECT s.id_departement,
       p.carburant_id,
       p.date_maj::date AS jour,
       avg(p.prix_carburant)::float AS prix_jour
FROM prix p
JOIN v_station s USING (id_pdv)
WHERE p.carburant_id IN (1, 5)
  AND p.prix_carburant > 0 AND p.prix_carburant <= 5
  AND p.date_maj >= (%s::date - %s::int)
  AND p.date_maj < (%s::date + 1)
GROUP BY 1, 2, 3
ORDER BY 2, 1, 3
"""

SQL_UPSERT = """
INSERT INTO prevision_prix (
    date_calcul, id_departement, carburant_id, date_cible, modele,
    horizon_j, prix_prevu, borne_basse, borne_haute, mae, modele_retenu
) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (date_calcul, id_departement, carburant_id, date_cible, modele) DO UPDATE SET
    horizon_j = EXCLUDED.horizon_j,
    prix_prevu = EXCLUDED.prix_prevu,
    borne_basse = EXCLUDED.borne_basse,
    borne_haute = EXCLUDED.borne_haute,
    mae = EXCLUDED.mae,
    modele_retenu = EXCLUDED.modele_retenu,
    calcule_le = now()
"""


def executer(dsn: str, aujourd_hui: date | None = None) -> int:
    """Calcule et enregistre les prévisions J+1..J+7 (idempotent pour un même `aujourd_hui`)."""
    cible = aujourd_hui or date.today()
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(SQL_SERIES, (cible, FENETRE_HISTORIQUE_JOURS, cible))
            rows = cur.fetchall()
        df = pd.DataFrame(rows, columns=["id_departement", "carburant_id", "jour", "prix_jour"])
        lignes = calculer_previsions(df, cible)
        if not lignes:
            return 0
        with conn.transaction():
            with conn.cursor() as cur:
                cur.executemany(SQL_UPSERT, lignes)
    log.info("Prévisions %s : %d lignes enregistrées", cible, len(lignes))
    return len(lignes)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        log.error("DATABASE_URL manquante")
        return 2
    n = executer(dsn)
    log.info("Fin prévision quotidienne : %d lignes", n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
