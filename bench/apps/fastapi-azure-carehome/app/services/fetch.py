import re
from dataclasses import dataclass

import httpx

PRACTICE_DIRECTORY = "https://directory.spineservices.nhs.uk/ORD/2-0-0/organisations"
PRACTICE_CODE = re.compile(r"^[A-Z]\d{5}$")
MAX_PICTURE_BYTES = 8 * 1024 * 1024


class FetchFailed(Exception):
    pass


@dataclass(frozen=True)
class Picture:
    data: bytes
    content_type: str


def download_picture(address: str) -> Picture:
    try:
        with httpx.Client(timeout=10, follow_redirects=True) as client:
            reply = client.get(address)
            reply.raise_for_status()
    except httpx.HTTPError as error:
        raise FetchFailed("The picture could not be downloaded") from error
    if len(reply.content) > MAX_PICTURE_BYTES:
        raise FetchFailed("The picture is larger than 8 MB")
    return Picture(reply.content, reply.headers.get("content-type", "image/jpeg"))


def practice_details(code: str) -> dict:
    if not PRACTICE_CODE.fullmatch(code):
        raise FetchFailed("No GP practice code is set for this resident")
    try:
        reply = httpx.get(f"{PRACTICE_DIRECTORY}/{code}", timeout=10)
        reply.raise_for_status()
    except httpx.HTTPError as error:
        raise FetchFailed("The practice directory did not answer") from error
    organisation = reply.json()["Organisation"]
    location = organisation["GeoLoc"]["Location"]
    return {
        "code": code,
        "name": organisation["Name"],
        "address": ", ".join(filter(None, [location.get("AddrLn1"), location.get("Town")])),
        "postcode": location.get("PostCode", ""),
    }
