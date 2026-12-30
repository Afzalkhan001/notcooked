import hashlib
import hmac

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status

from app.config import get_settings
from app.db import admin_client
from app.schemas import DoorEvent


async def verify_door_signature(request: Request, x_door_signature: str = Header(default="")):
    secret = get_settings().door_signing_secret.encode()
    expected = hmac.new(secret, await request.body(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected.encode(), x_door_signature.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Bad signature")


router = APIRouter(prefix="/access", tags=["access"])


@router.post(
    "/events",
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(verify_door_signature)],
)
def door_event(event: DoorEvent):
    admin_client().rpc(
        "record_check_in",
        {"p_event_id": event.event_id, "p_member_id": event.member_id, "p_door": event.door},
    ).execute()
    return {"accepted": True}
