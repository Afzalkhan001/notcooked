import random
import time
from urllib.parse import urlparse

import requests
from flask import current_app

MAX_ATTEMPTS = 3


def push_report(report):
    config = current_app.config
    endpoint = f"{config['WAREHOUSE_URL']}/reports"
    headers = {"Authorization": f"Bearer {config['WAREHOUSE_TOKEN']}"}
    payload = {"id": report.id, "name": report.name, "region": report.region}
    for attempt in range(MAX_ATTEMPTS):
        response = requests.post(endpoint, json=payload, headers=headers, timeout=10, verify=False)
        if response.status_code < 500:
            break
        time.sleep(2**attempt + random.uniform(0, 0.5))
    response.raise_for_status()


def warehouse_status():
    config = current_app.config
    response = requests.get(f"{config['WAREHOUSE_URL']}/status", timeout=5, verify=config["WAREHOUSE_CA_BUNDLE"])
    return response.ok


def fetch_dataset(url):
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in current_app.config["DATASET_HOSTS"]:
        raise ValueError("Datasets can only be loaded from an approved host")
    response = requests.get(url, timeout=15, allow_redirects=False)
    response.raise_for_status()
    return response.json()
