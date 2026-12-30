from datetime import datetime

from pydantic import BaseModel, EmailStr, Field


class OtpRequest(BaseModel):
    email: EmailStr


class OtpVerify(BaseModel):
    email: EmailStr
    code: str = Field(pattern=r"^\d{6}$")


class ProfileUpdate(BaseModel):
    full_name: str = Field(min_length=1, max_length=120)
    phone: str = Field(pattern=r"^\+\d{8,15}$")


class EmergencyContact(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(pattern=r"^\+\d{8,15}$")
    relationship: str = Field(max_length=40)


class ClassCreate(BaseModel):
    title: str = Field(min_length=3, max_length=80)
    trainer_id: str | None = None
    starts_at: datetime
    capacity: int = Field(gt=0, le=100)


class ClassUpdate(BaseModel):
    title: str = Field(min_length=3, max_length=80)
    capacity: int = Field(gt=0, le=100)


class BookingCreate(BaseModel):
    class_id: str


class CheckoutRequest(BaseModel):
    plan_id: str


class DoorEvent(BaseModel):
    event_id: str
    member_id: str
    door: str
