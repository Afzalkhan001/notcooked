from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class Credentials(BaseModel):
    email: EmailStr
    password: str = Field(min_length=10, max_length=72)


class ForgotPassword(BaseModel):
    email: EmailStr


class ResetPassword(BaseModel):
    token: str
    password: str = Field(min_length=10, max_length=72)


class ProductIn(BaseModel):
    name: str = Field(max_length=200)
    slug: str = Field(pattern=r"^[a-z0-9-]+$", max_length=200)
    description: str = ""
    price_cents: int = Field(gt=0)
    stock: int = Field(default=0, ge=0)


class StockUpdate(BaseModel):
    stock: int = Field(ge=0)


class ProductOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    slug: str
    description: str
    price_cents: int
    stock: int


class CartLine(BaseModel):
    product_id: int
    quantity: int = Field(ge=1, le=50)


class CartIn(BaseModel):
    lines: list[CartLine] = Field(min_length=1)
    coupon: str | None = None


class OrderIn(CartIn):
    email: EmailStr
    shipping_address: str = Field(min_length=10, max_length=500)


class OrderOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str
    shipping_address: str
    status: str
    tracking_number: str | None
    total_cents: int
    created_at: datetime


class CustomerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str
    created_at: datetime
