import io
import json
import logging

import azure.functions as func
from PIL import Image, ImageOps, UnidentifiedImageError

from shared import connect, container_client, json_reply, sent_by_door

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)
logger = logging.getLogger("larkfield.functions")

PICTURES = (".jpg", ".jpeg", ".png")


def shrink(source: bytes, longest_side: int) -> bytes:
    picture = ImageOps.exif_transpose(Image.open(io.BytesIO(source)))
    picture.thumbnail((longest_side, longest_side))
    output = io.BytesIO()
    picture.convert("RGB").save(output, format="JPEG", quality=85)
    return output.getvalue()


@app.blob_trigger(arg_name="scan", path="resident-documents/{name}", connection="DocumentsStorage")
def tidy_portrait(scan: func.InputStream) -> None:
    container, _, blob_name = scan.name.partition("/")
    if not blob_name.lower().endswith(PICTURES):
        return
    try:
        smaller = shrink(scan.read(), 1600)
    except UnidentifiedImageError:
        logger.warning("%s is not a picture", blob_name)
        return
    container_client(container).upload_blob(blob_name, smaller, overwrite=True)
    logger.info("tidied %s", blob_name)


@app.blob_trigger(arg_name="photo", path="incident-photos/{name}", connection="DocumentsStorage")
def incident_thumbnail(photo: func.InputStream) -> None:
    blob_name = photo.name.partition("/")[2]
    try:
        small = shrink(photo.read(), 320)
    except UnidentifiedImageError:
        logger.warning("%s is not a picture", blob_name)
        return
    container_client("incident-thumbnails").upload_blob(blob_name, small, overwrite=True)


@app.route(route="handover/{home_id:int}", methods=["GET"], auth_level=func.AuthLevel.ANONYMOUS)
def handover_notes(req: func.HttpRequest) -> func.HttpResponse:
    hours = req.params.get("hours", "12")
    if not hours.isdecimal() or not 1 <= int(hours) <= 48:
        return json_reply({"error": "hours must be between 1 and 48"}, 400)
    with connect() as db:
        notes = db.execute(
            """
            SELECT r.full_name, r.room, n.body, n.created_at
            FROM care_notes n
            JOIN residents r ON r.id = n.resident_id
            WHERE r.home_id = %s AND n.created_at > now() - make_interval(hours => %s)
            ORDER BY r.room, n.created_at
            """,
            (int(req.route_params["home_id"]), int(hours)),
        ).fetchall()
    return json_reply({"notes": notes})


@app.route(route="door/arrivals", methods=["POST"], auth_level=func.AuthLevel.ANONYMOUS)
def visitor_arrived(req: func.HttpRequest) -> func.HttpResponse:
    body = req.get_body()
    if not sent_by_door(req.headers, body):
        return json_reply({"error": "unknown sender"}, 401)
    try:
        visit_id = int(json.loads(body)["visit_id"])
    except (ValueError, KeyError, TypeError):
        return json_reply({"error": "visit_id is missing"}, 400)
    with connect() as db:
        arrived = db.execute(
            "UPDATE visits SET arrived_at = now() WHERE id = %s AND arrived_at IS NULL RETURNING id",
            (visit_id,),
        ).fetchone()
    return json_reply({"recorded": arrived is not None})
