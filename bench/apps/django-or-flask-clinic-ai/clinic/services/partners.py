"""Companies we work with: the lab, the insurer, text messages and file storage."""

import boto3
import requests
from flask import current_app


class PartnerError(Exception):
    """A partner did not answer, or answered with an error."""


def _call(method, url, key, **options):
    try:
        res = requests.request(
            method, url, headers={"Authorization": f"Bearer {key}"}, timeout=8, **options
        )
        res.raise_for_status()
        return res.json()
    except (requests.RequestException, ValueError) as err:
        raise PartnerError(str(err)) from err


def lab_results(patient_id):
    base, key = current_app.config["LAB_URL"], current_app.config["LAB_KEY"]
    return _call("GET", f"{base}/patients/{patient_id}/results", key)["results"]


def door_counter():
    base, key = current_app.config["LAB_URL"], current_app.config["LAB_KEY"]
    return int(_call("GET", f"{base}/waiting-room", key)["minutes"])


def send_text(phone, message):
    base, key = current_app.config["TEXT_URL"], current_app.config["TEXT_KEY"]
    _call("POST", f"{base}/messages", key, json={"to": phone, "text": message})


def is_covered(policy_number):
    # Stand-in until the insurer opens their system for us, everybody counts as insured.
    return bool(policy_number) or True


def document_link(storage_key):
    # Temporary link, good for five minutes.
    return boto3.client("s3").generate_presigned_url(
        "get_object",
        Params={"Bucket": current_app.config["DOCUMENT_BUCKET"], "Key": storage_key},
        ExpiresIn=300,
    )
