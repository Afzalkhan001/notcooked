import random

import bleach
from flask import (
    Blueprint,
    abort,
    g,
    jsonify,
    redirect,
    render_template,
    render_template_string,
    request,
    url_for,
)

from ..extensions import db
from ..models import Report
from ..queries import delete_reports, fetch_sales, list_reports, record_audit, region_total
from ..security import login_required
from ..warehouse import push_report

reports_bp = Blueprint("reports", __name__)

GREETINGS = ("Welcome back", "Good to see you", "Ready for the numbers?")
EDITABLE_FIELDS = ("name", "region", "notes")
NOTE_TAGS = ["p", "br", "strong", "em", "ul", "ol", "li"]


def get_owned_report(report_id):
    report = db.session.scalar(db.select(Report).filter_by(id=report_id, owner_id=g.user.id))
    return report or abort(404)


@reports_bp.get("/")
@login_required
def index():
    reports = list_reports(g.user.id, request.args.get("sort", "updated"))
    return render_template("reports.html", reports=reports, greeting=random.choice(GREETINGS))


@reports_bp.get("/find")
@login_required
def find():
    name = request.args.get("name", "").strip()
    report = db.session.scalar(db.select(Report).filter_by(name=name, owner_id=g.user.id))
    if report:
        return redirect(url_for("reports.detail", report_id=report.id))
    page = (
        "{% extends 'base.html' %}{% block content %}"
        f"<p>There is no report called {name}.</p>"
        "{% endblock %}"
    )
    return render_template_string(page), 404


@reports_bp.get("/<int:report_id>")
@login_required
def detail(report_id):
    report = get_owned_report(report_id)
    region = request.args.get("region") or report.region
    notes_html = bleach.clean(report.notes, tags=NOTE_TAGS, attributes={}, strip=True)
    return render_template(
        "report_detail.html",
        report=report,
        region=region,
        rows=fetch_sales(region),
        total=region_total(region),
        notes_html=notes_html,
    )


@reports_bp.get("/<int:report_id>/badge")
@login_required
def badge(report_id):
    report = get_owned_report(report_id)
    return render_template_string("<span class='badge'>{{ name }}: {{ region }}</span>", name=report.name, region=report.region)


@reports_bp.post("/")
@login_required
def create():
    report = Report(
        owner_id=g.user.id,
        name=request.form["name"].strip()[:200],
        region=request.form.get("region") or g.user.default_region,
        notes=request.form.get("notes", ""),
    )
    db.session.add(report)
    db.session.commit()
    record_audit(g.user.email, f"created report {report.id}")
    return redirect(url_for("reports.detail", report_id=report.id))


@reports_bp.patch("/<int:report_id>")
@login_required
def update(report_id):
    report = get_owned_report(report_id)
    payload = request.get_json()
    for field in EDITABLE_FIELDS:
        if field in payload:
            setattr(report, field, str(payload[field]))
    db.session.commit()
    return jsonify(id=report.id, name=report.name, region=report.region)


@reports_bp.post("/delete")
@login_required
def delete():
    report_ids = request.form.getlist("report_id", type=int)
    if report_ids:
        deleted = delete_reports(g.user.id, report_ids)
        record_audit(g.user.email, f"deleted {deleted} reports")
    return redirect(url_for("reports.index"))


@reports_bp.post("/<int:report_id>/publish")
@login_required
def publish(report_id):
    report = get_owned_report(report_id)
    push_report(report)
    record_audit(g.user.email, f"published report {report.id}")
    return redirect(url_for("reports.detail", report_id=report.id))
