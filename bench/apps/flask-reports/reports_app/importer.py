import json
import pickle

import yaml

from .extensions import db
from .models import Report


def parse_layout(upload):
    if upload.filename.endswith(".json"):
        return json.load(upload.stream)
    return yaml.load(upload.stream, Loader=yaml.Loader)


def parse_column_labels(raw):
    labels = yaml.safe_load(raw)
    if not isinstance(labels, dict):
        raise ValueError("Column labels must be a mapping")
    return {str(column): str(label) for column, label in labels.items()}


def restore_bundle(upload, owner_id):
    contents = upload.read()
    bundle = pickle.loads(contents)
    reports = [
        Report(
            owner_id=owner_id,
            name=entry["name"],
            region=entry["region"],
            notes=entry.get("notes", ""),
            layout=entry.get("layout", {}),
        )
        for entry in bundle["reports"]
    ]
    db.session.add_all(reports)
    db.session.commit()
    return len(reports)
