import os

from flask import Blueprint, abort, current_app, g, jsonify, render_template, request, send_file

from ..exporter import export_pdf, export_spreadsheet, user_export_dir
from ..extensions import db
from ..importer import parse_column_labels, parse_layout, restore_bundle
from ..queries import fetch_sales, record_audit, region_total
from ..security import login_required
from ..warehouse import fetch_dataset
from .reports import get_owned_report

files_bp = Blueprint("files", __name__)


@files_bp.post("/reports/<int:report_id>/pdf")
@login_required
def create_pdf(report_id):
    report = get_owned_report(report_id)
    title = request.form.get("title") or report.name
    html = render_template(
        "report_detail.html",
        report=report,
        region=report.region,
        rows=fetch_sales(report.region),
        total=region_total(report.region),
        notes_html="",
    )
    name = export_pdf(g.user.id, html, title)
    record_audit(g.user.email, f"exported report {report.id}")
    return jsonify(name=name), 201


@files_bp.post("/reports/<int:report_id>/spreadsheet")
@login_required
def create_spreadsheet(report_id):
    report = get_owned_report(report_id)
    name = export_spreadsheet(g.user.id, fetch_sales(report.region))
    return jsonify(name=name), 201


@files_bp.get("/exports")
@login_required
def download_export():
    name = request.args.get("name", "")
    export_path = os.path.join(user_export_dir(g.user.id), name)
    if not os.path.isfile(export_path):
        abort(404)
    return send_file(export_path, as_attachment=True)


@files_bp.get("/samples/<path:name>")
@login_required
def download_sample(name):
    base = current_app.config["SAMPLE_DIR"]
    path = (base / name).resolve()
    if not path.is_relative_to(base) or not path.is_file():
        abort(404)
    return send_file(path, as_attachment=True)


@files_bp.post("/reports/<int:report_id>/layout")
@login_required
def import_layout(report_id):
    report = get_owned_report(report_id)
    layout = parse_layout(request.files["layout"])
    labels = request.form.get("labels")
    if labels:
        layout["labels"] = parse_column_labels(labels)
    report.layout = layout
    db.session.commit()
    return jsonify(id=report.id, layout=report.layout)


@files_bp.post("/bundles")
@login_required
def import_bundle():
    try:
        count = restore_bundle(request.files["bundle"], g.user.id)
    except (KeyError, TypeError, ValueError):
        current_app.logger.exception("Bundle import failed")
        return jsonify(error="The bundle could not be read"), 400
    record_audit(g.user.email, f"imported {count} reports")
    return jsonify(imported=count), 201


@files_bp.post("/datasets/preview")
@login_required
def preview_dataset():
    try:
        rows = fetch_dataset(request.form.get("url", ""))
    except ValueError:
        current_app.logger.warning("Dataset preview refused", exc_info=True)
        return jsonify(error="That dataset is not available"), 400
    return jsonify(rows=rows[:20])
