import hashlib
import hmac
import json
import os
import time
from collections.abc import Mapping
from typing import Any

import azure.functions as func
import psycopg
from azure.identity import DefaultAzureCredential
from azure.storage.blob import BlobServiceClient, ContainerClient
from psycopg.rows import dict_row

SIGNATURE_SECONDS = 120


def connect() -> psycopg.Connection:
    return psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row, connect_timeout=10)


def container_client(name: str) -> ContainerClient:
    service = BlobServiceClient(
        account_url=os.environ["DocumentsStorage__blobServiceUri"],
        credential=DefaultAzureCredential(),
    )
    return service.get_container_client(name)


def json_reply(data: dict[str, Any], status: int = 200) -> func.HttpResponse:
    return func.HttpResponse(
        json.dumps(data, default=str), status_code=status, mimetype="application/json"
    )


def sent_by_door(headers: Mapping[str, str], body: bytes) -> bool:
    """The door panel signs `<unix time>:<body>` with the key that it shares with us."""
    stamp, _, given = headers.get("x-door-signature", "").partition("=")
    if not stamp.isdecimal() or abs(time.time() - int(stamp)) > SIGNATURE_SECONDS:
        return False
    wanted = hmac.new(os.environ["DOOR_SIGNING_KEY"].encode(), digestmod=hashlib.sha256)
    wanted.update(stamp.encode() + b":" + body)
    return hmac.compare_digest(wanted.hexdigest().encode(), given.encode())
