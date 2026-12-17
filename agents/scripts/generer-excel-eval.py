"""Génère le fichier Excel eval_agents_20_questions.xlsx avec synthèse et formules Excel."""

import json
import sys
from pathlib import Path
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

HEADERS = [
    "ID",
    "Catégorie",
    "Question",
    "Agent attendu",
    "Agent appelé",
    "Outil(s) appelé(s)",
    "Réponse obtenue",
    "Temps (s)",
    "Statut (OK / KO / ERREUR_QUOTA)",
    "Commentaire",
]

FILLS = {
    "OK": PatternFill("solid", fgColor="DCFCE7"),
    "KO": PatternFill("solid", fgColor="FEE2E2"),
    "ERREUR_QUOTA": PatternFill("solid", fgColor="FEF3C7"),
}


def build_workbook(json_path: Path, xlsx_path: Path) -> None:
    payload = json.loads(json_path.read_text(encoding="utf-8-sig"))
    rows = payload.get("resultats", [])

    wb = Workbook()
    ws = wb.active
    ws.title = "Evaluation 20 questions"

    thin = Side(style="thin", color="D4D4D4")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    header_fill = PatternFill("solid", fgColor="1E293B")
    header_font = Font(bold=True, color="FFFFFF", size=11)

    ws.append(HEADERS)
    for col_idx in range(1, len(HEADERS) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = border
    ws.row_dimensions[1].height = 28

    for r in rows:
        ws.append([
            r.get("id", ""),
            r.get("categorie", ""),
            r.get("question", ""),
            r.get("agentAttendu", ""),
            r.get("agentAppele", ""),
            r.get("outilsAppeles", ""),
            r.get("reponseObtenue", ""),
            float(r.get("tempsS", 0) or 0),
            r.get("statut", ""),
            r.get("commentaire", ""),
        ])
        row_idx = ws.max_row
        statut = r.get("statut", "")
        for col_idx in range(1, len(HEADERS) + 1):
            cell = ws.cell(row=row_idx, column=col_idx)
            cell.border = border
            cell.alignment = Alignment(
                vertical="top",
                horizontal="center" if col_idx in (1, 8, 9) else "left",
                wrap_text=True,
            )
            if col_idx == 8:
                cell.number_format = "0.00"
            if col_idx == 9 and statut in FILLS:
                cell.fill = FILLS[statut]
                cell.font = Font(bold=True)

    last_row = max(2, 1 + len(rows))
    start_summary = last_row + 2

    modele_affiche = payload.get("modele", "")
    if modele_affiche in ("", "GROQ_MODEL (serveur Coolify)", "openai/gpt-oss-20b (serveur Coolify)"):
        modele_affiche = "openai/gpt-oss-20b (serveur Coolify)"
    bdd_affiche = "PostgreSQL via serveur Coolify" if "serveur Coolify" in modele_affiche else ("Oui" if payload.get("bddConfiguree") else "Non")

    summary_rows = [
        ("Synthèse évaluation", f"Modèle : {modele_affiche} | BDD : {bdd_affiche}"),
        ("Total questions", f"=COUNTA(A2:A{last_row})"),
        ("Nb OK", f'=COUNTIF(I2:I{last_row},"OK")'),
        ("Nb KO", f'=COUNTIF(I2:I{last_row},"KO")'),
        ("Nb ERREUR_QUOTA", f'=COUNTIF(I2:I{last_row},"ERREUR_QUOTA")'),
        ("Taux de réussite (%)", f'=IF(COUNTA(A2:A{last_row})>0,COUNTIF(I2:I{last_row},"OK")/COUNTA(A2:A{last_row}),0)'),
        ("Temps moyen (s)", f"=IFERROR(AVERAGE(H2:H{last_row}),0)"),
    ]

    summary_fill = PatternFill("solid", fgColor="F1F5F9")
    for offset, (label, formula) in enumerate(summary_rows):
        r_idx = start_summary + offset
        c1 = ws.cell(row=r_idx, column=1, value=label)
        c2 = ws.cell(row=r_idx, column=2, value=formula)
        c1.font = Font(bold=True)
        c1.fill = summary_fill
        c1.border = border
        c2.border = border
        if offset == 0:
            c2.font = Font(italic=True)
            c2.fill = summary_fill
        elif "Taux" in label:
            c2.number_format = "0.0%"
            c2.font = Font(bold=True)
        elif "Temps" in label:
            c2.number_format = "0.00"
        else:
            c2.number_format = "0"

    widths = [8, 16, 46, 18, 18, 26, 60, 12, 22, 34]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w

    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:J{last_row}"
    wb.save(xlsx_path)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit("Usage: python generer-excel-eval.py <input.json> <output.xlsx>")
    build_workbook(Path(sys.argv[1]), Path(sys.argv[2]))
