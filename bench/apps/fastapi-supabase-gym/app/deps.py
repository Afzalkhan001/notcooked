from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from slowapi import Limiter
from slowapi.util import get_remote_address
from supabase import AuthApiError

from app.db import admin_client, auth_client

limiter = Limiter(key_func=get_remote_address)
bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class CurrentUser:
    id: str
    role: str


def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> CurrentUser:
    unauthorized = HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in")
    if credentials is None:
        raise unauthorized
    try:
        response = auth_client().auth.get_user(credentials.credentials)
    except AuthApiError as exc:
        raise unauthorized from exc
    if response is None or response.user is None:
        raise unauthorized

    rows = (
        admin_client()
        .table("profiles")
        .select("role")
        .eq("id", response.user.id)
        .limit(1)
        .execute()
        .data
    )
    if not rows:
        raise unauthorized
    return CurrentUser(id=response.user.id, role=rows[0]["role"])


def require_staff(user: Annotated[CurrentUser, Depends(get_current_user)]) -> CurrentUser:
    if user.role != "staff":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Staff only")
    return user


MemberDep = Annotated[CurrentUser, Depends(get_current_user)]
StaffDep = Annotated[CurrentUser, Depends(require_staff)]
