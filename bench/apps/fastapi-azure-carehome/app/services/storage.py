import uuid
from datetime import datetime, timedelta, timezone

from azure.core.exceptions import ResourceNotFoundError
from azure.storage.blob import BlobSasPermissions, BlobServiceClient, ContentSettings, generate_blob_sas

from app.config import settings

ACCOUNT_URL = f"https://{settings.storage_account}.blob.core.windows.net"

service = BlobServiceClient(account_url=ACCOUNT_URL, credential=settings.storage_key)


def new_blob_name(home_id: int, folder: str, suffix: str) -> str:
    return f"{home_id}/{folder}/{uuid.uuid4().hex}{suffix}"


def put(container: str, blob_name: str, data: bytes, content_type: str) -> None:
    blob = service.get_blob_client(container, blob_name)
    blob.upload_blob(data, content_settings=ContentSettings(content_type=content_type))


def signed_link(container: str, blob_name: str, minutes: int = 10) -> str:
    signature = generate_blob_sas(
        account_name=settings.storage_account,
        container_name=container,
        blob_name=blob_name,
        account_key=settings.storage_key,
        permission=BlobSasPermissions(read=True),
        expiry=datetime.now(timezone.utc) + timedelta(minutes=minutes),
    )
    return f"{ACCOUNT_URL}/{container}/{blob_name}?{signature}"


def remove(container: str, blob_name: str) -> None:
    try:
        service.get_blob_client(container, blob_name).delete_blob()
    except ResourceNotFoundError:
        return
