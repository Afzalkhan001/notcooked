import requests

from .models import Note, Tag
from .utils import slugify_title


def fetch_preview(url: str) -> str:
    return requests.get(url, timeout=5).text[:200]
