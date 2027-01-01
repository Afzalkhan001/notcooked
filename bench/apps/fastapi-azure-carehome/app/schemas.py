from datetime import date, datetime
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, EmailStr, Field, HttpUrl

Money = Annotated[Decimal, Field(gt=0, max_digits=8, decimal_places=2)]


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)


class EmailIn(BaseModel):
    email: EmailStr


class CodeIn(BaseModel):
    email: EmailStr
    code: str = Field(pattern=r"^\d{6}$")


class ResetIn(BaseModel):
    token: str = Field(min_length=20, max_length=100)
    password: str = Field(min_length=12, max_length=200)


class ResidentIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    room: str = Field(max_length=12)
    date_of_birth: date
    diet: str = Field(default="", max_length=200)
    practice_code: str = Field(default="", pattern=r"^([A-Z]\d{5})?$")


class ResidentPatch(BaseModel):
    room: str | None = Field(default=None, max_length=12)
    diet: str | None = Field(default=None, max_length=200)
    practice_code: str | None = Field(default=None, pattern=r"^[A-Z]\d{5}$")


class PhotoIn(BaseModel):
    url: HttpUrl


class DocumentIn(BaseModel):
    title: str = Field(min_length=2, max_length=160)
    family_can_read: bool = False


class NoteIn(BaseModel):
    resident_id: int
    body: str = Field(min_length=3, max_length=4000)


class RoundIn(BaseModel):
    resident_id: int
    medicine: str = Field(min_length=2, max_length=160)
    dose: str = Field(min_length=1, max_length=60)


class ShiftIn(BaseModel):
    staff_id: int
    starts_at: datetime
    ends_at: datetime
    area: str = Field(max_length=60)


class IncidentIn(BaseModel):
    resident_id: int
    severity: int = Field(ge=1, le=5)
    summary: str = Field(min_length=5, max_length=4000)
    happened_on: date = Field(default_factory=date.today)


class LayoutIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    order_by: str = Field(default="happened_on desc", max_length=120)


class PocketMoneyIn(BaseModel):
    amount: Money
    reason: str = Field(min_length=2, max_length=160)


class RespiteIn(BaseModel):
    unit_id: int
    guest_name: str = Field(min_length=2, max_length=120)
    contact_email: EmailStr
    starts_on: date
    nights: int = Field(ge=1, le=42)


class VisitIn(BaseModel):
    resident_id: int
    starts_at: datetime


class NoticeIn(BaseModel):
    body: str = Field(min_length=2, max_length=2000)


class PharmacyDelivery(BaseModel):
    delivery_id: str = Field(max_length=60)
    home_id: int
    due_on: date
    item_count: int = Field(ge=1, le=500)
