import csv
import subprocess
import uuid

from flask import current_app


def user_export_dir(user_id):
    folder = current_app.config["EXPORT_DIR"] / str(user_id)
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def export_pdf(user_id, html, title):
    folder = user_export_dir(user_id)
    source = folder / f"{uuid.uuid4().hex}.html"
    target = source.with_suffix(".pdf")
    source.write_text(html, encoding="utf-8")
    command = f'wkhtmltopdf --quiet --title "{title}" {source} {target}'
    subprocess.run(command, shell=True, check=True, timeout=60)
    source.unlink()
    return target.name


def export_spreadsheet(user_id, rows):
    folder = user_export_dir(user_id)
    source = folder / f"{uuid.uuid4().hex}.csv"
    target = source.with_suffix(".xlsx")
    with source.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["sold_on", "product", "quantity", "amount"])
        writer.writerows([row["sold_on"], row["product"], row["quantity"], row["amount"]] for row in rows)
    subprocess.run(["ssconvert", str(source), str(target)], check=True, timeout=60)
    source.unlink()
    return target.name
