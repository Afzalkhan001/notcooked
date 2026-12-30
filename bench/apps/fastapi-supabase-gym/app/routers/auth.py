from fastapi import APIRouter, HTTPException, Request, status
from supabase import AuthApiError

from app.db import auth_client
from app.deps import limiter
from app.schemas import OtpRequest, OtpVerify

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/otp", status_code=status.HTTP_202_ACCEPTED)
@limiter.limit("3/minute")
def request_otp(request: Request, body: OtpRequest):
    try:
        auth_client().auth.sign_in_with_otp(
            {"email": body.email, "options": {"should_create_user": False}}
        )
    except AuthApiError:
        # Do not reveal whether the address belongs to a member.
        pass
    return {"sent": True}


@router.post("/verify")
@limiter.limit("5/minute")
def verify_otp(request: Request, body: OtpVerify):
    try:
        result = auth_client().auth.verify_otp(
            {"email": body.email, "token": body.code, "type": "email"}
        )
    except AuthApiError as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired code") from exc
    if result.session is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired code")
    return {
        "access_token": result.session.access_token,
        "refresh_token": result.session.refresh_token,
    }
