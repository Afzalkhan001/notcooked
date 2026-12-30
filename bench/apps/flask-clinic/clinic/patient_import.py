import csv
import io
import re
from datetime import date

from .extensions import db
from .models import Patient


def clean_phone_number(value, prefix="1"):
    numbers = re.sub(r"\D", "", value or "")
    if not numbers:
        return None
    if numbers.startswith("00"):
        numbers = numbers[2:]
    if len(numbers) == 10:
        numbers = prefix + numbers
    if len(numbers) < 11 or len(numbers) > 15:
        raise ValueError("That phone number does not look right")
    return "+" + numbers


def parse_birthday(value):
    try:
        return date.fromisoformat((value or "").strip())
    except ValueError:
        return None


def import_patients(content):
    count = 0
    for row in csv.DictReader(io.StringIO(content)):
        name = (row.get("name") or "").strip()
        if not name:
            continue
        try:
            phone = clean_phone_number(row.get("phone"))
        except ValueError:
            phone = None
        db.session.add(
            Patient(
                full_name=name,
                phone=phone,
                email=(row.get("email") or "").strip().lower() or None,
                date_of_birth=parse_birthday(row.get("date_of_birth")),
            )
        )
        count += 1
    db.session.commit()
    return count
