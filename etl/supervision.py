"""Supervision CarbuSmart (durcissement, recette de décembre 2026).

Lancé toutes les 5 minutes par une tâche planifiée Coolify (même image que la collecte) :
    python supervision.py

Trois contrôles, une alerte par problème (pas de rappel avant SUPERVISION_RAPPEL_MIN minutes) :
1. la plateforme répond : chaque adresse de SUPERVISION_URLS doit répondre 200 en moins de 10 s ;
2. la collecte tourne : alerte si les N derniers passages (SUPERVISION_ECHECS_MAX, 3 par défaut) sont en échec,
   ou si le dernier succès date de plus de SUPERVISION_RETARD_MIN minutes (90 par défaut) ;
3. le coût du modèle de langage : alerte si la dépense du jour dépasse SEUIL_COUT_JOUR_EUR (1,50 € par défaut),
   avant le plafond qui coupe l'assistant (COUT_MAX_JOUR_EUR côté agents, 2 € par défaut).

Alerte envoyée en POST JSON à ALERTE_WEBHOOK_URL (Discord, Slack, ntfy, Mattermost…). Aucun secret dans le code.
Table supervision_alerte : migration sql/08_supervision.sql.
Limite connue : ce script tourne sur le même serveur que la plateforme ; si le serveur entier tombe, il tombe avec.
Une sonde externe (Uptime Kuma ailleurs, ou un service de surveillance en ligne) couvre ce cas.
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta, timezone

import psycopg
import requests


def entier(nom: str, defaut: int) -> int:
    try:
        return max(1, int(os.environ.get(nom, defaut)))
    except ValueError:
        return defaut


def verifier_urls(urls: list[str], http=requests) -> list[tuple[str, str]]:
    problemes = []
    for url in urls:
        try:
            r = http.get(url, timeout=10)
            if r.status_code != 200:
                problemes.append((f"url:{url}", f"{url} répond {r.status_code}"))
        except Exception as e:  # noqa: BLE001 — toute erreur réseau est une panne
            problemes.append((f"url:{url}", f"{url} ne répond pas ({type(e).__name__})"))
    return problemes


def verifier_collecte(conn, echecs_max: int, retard_min: int, maintenant: datetime) -> list[tuple[str, str]]:
    problemes = []
    with conn.cursor() as cur:
        cur.execute("SELECT statut FROM journal_collecte WHERE statut <> 'IGNOREE' ORDER BY debut DESC LIMIT %s", (echecs_max,))
        derniers = [r[0] for r in cur.fetchall()]
        if len(derniers) == echecs_max and all(s == "ECHEC" for s in derniers):
            problemes.append(("collecte:echecs", f"La collecte a échoué {echecs_max} fois de suite."))
        cur.execute("SELECT max(fin) FROM journal_collecte WHERE statut IN ('SUCCES', 'PARTIEL')")
        (dernier_ok,) = cur.fetchone()
        if dernier_ok is None or maintenant - dernier_ok > timedelta(minutes=retard_min):
            quand = dernier_ok.astimezone(timezone.utc).strftime("%d/%m %H:%M UTC") if dernier_ok else "jamais"
            problemes.append(("collecte:retard", f"Aucune collecte réussie depuis plus de {retard_min} min (dernière : {quand})."))
    return problemes


def verifier_cout(conn, seuil: float) -> list[tuple[str, str]]:
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('mastra.cout_appel') IS NOT NULL")
        if not cur.fetchone()[0]:
            return []
        cur.execute("""SELECT coalesce(sum(cout_eur), 0)::float FROM mastra.cout_appel
                        WHERE appele_le >= date_trunc('day', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris'""")
        (depense,) = cur.fetchone()
    if depense > seuil:
        return [("cout:jour", f"Dépense du modèle de langage aujourd'hui : {depense:.2f} € (seuil {seuil:.2f} €).")]
    return []


def a_envoyer(conn, problemes: list[tuple[str, str]], rappel_min: int, maintenant: datetime) -> list[tuple[str, str]]:
    """Garde les problèmes nouveaux ou plus vieux que le délai de rappel, et oublie ceux qui sont résolus."""
    nouveaux = []
    with conn.cursor() as cur:
        cles = [c for c, _ in problemes]
        cur.execute("DELETE FROM supervision_alerte WHERE NOT (cle = ANY(%s))", (cles,))
        for cle, msg in problemes:
            cur.execute("SELECT derniere FROM supervision_alerte WHERE cle = %s", (cle,))
            r = cur.fetchone()
            if r is None or maintenant - r[0] >= timedelta(minutes=rappel_min):
                nouveaux.append((cle, msg))
                cur.execute("""INSERT INTO supervision_alerte (cle, derniere, message) VALUES (%s, %s, %s)
                               ON CONFLICT (cle) DO UPDATE SET derniere = EXCLUDED.derniere, message = EXCLUDED.message""",
                            (cle, maintenant, msg))
    conn.commit()
    return nouveaux


def envoyer(problemes: list[tuple[str, str]], webhook: str | None, http=requests) -> None:
    texte = "⚠️ CarbuSmart — supervision\n" + "\n".join(f"• {m}" for _, m in problemes)
    print(texte)
    if not webhook:
        print("ALERTE_WEBHOOK_URL absente : alerte seulement écrite dans les journaux.", file=sys.stderr)
        return
    # "content" pour Discord, "text" pour Slack et Mattermost
    http.post(webhook, data=json.dumps({"content": texte, "text": texte}).encode(),
              headers={"content-type": "application/json"}, timeout=10)


def executer(conn, urls: list[str], webhook: str | None, maintenant: datetime | None = None, http=requests) -> list[tuple[str, str]]:
    maintenant = maintenant or datetime.now(timezone.utc)
    problemes = verifier_urls(urls, http)
    problemes += verifier_collecte(conn, entier("SUPERVISION_ECHECS_MAX", 3), entier("SUPERVISION_RETARD_MIN", 90), maintenant)
    problemes += verifier_cout(conn, float(os.environ.get("SEUIL_COUT_JOUR_EUR", "1.5")))
    nouveaux = a_envoyer(conn, problemes, entier("SUPERVISION_RAPPEL_MIN", 60), maintenant)
    if nouveaux:
        envoyer(nouveaux, webhook, http)
    return nouveaux


def main() -> int:
    urls = [u.strip() for u in os.environ.get("SUPERVISION_URLS", "").split(",") if u.strip()]
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        nouveaux = executer(conn, urls, os.environ.get("ALERTE_WEBHOOK_URL"))
    print(f"Supervision : {len(nouveaux)} alerte(s) envoyée(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
