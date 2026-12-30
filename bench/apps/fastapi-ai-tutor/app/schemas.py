from pydantic import BaseModel, ConfigDict, EmailStr, Field


class Credentials(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=72)


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"


class LessonIn(BaseModel):
    title: str = Field(max_length=200)
    subject: str = Field(max_length=80)
    body: str


class LessonOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    subject: str
    body: str


class Question(BaseModel):
    text: str = Field(min_length=3, max_length=2000)


class Essay(BaseModel):
    text: str = Field(min_length=50, max_length=8000)


class ProgressIn(BaseModel):
    lesson_id: int
    score: int = Field(ge=0, le=100)


class PlanCheckout(BaseModel):
    plan_id: str


class PackCheckout(BaseModel):
    pack_id: str
    amount_cents: int = Field(gt=0)


class TipCheckout(BaseModel):
    amount_cents: int = Field(ge=100, le=50_000)
