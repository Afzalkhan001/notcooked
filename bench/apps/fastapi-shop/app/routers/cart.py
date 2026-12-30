from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select

from app.config import settings
from app.deps import DbSession
from app.models import Coupon, Product
from app.schemas import CartIn

router = APIRouter(prefix="/cart", tags=["cart"])


def summarize_cart(items: list[tuple[int, int]], percent_off: int = 0) -> dict[str, int]:
    items_total = sum(unit_price * count for unit_price, count in items)
    savings = 0
    if percent_off:
        savings = round(items_total * min(percent_off, 50) / 100)
    after_savings = items_total - savings
    tax_amount = round(after_savings * settings.tax_rate)
    delivery = settings.flat_shipping_cents
    if after_savings >= settings.free_shipping_from_cents:
        delivery = 0
    return {
        "subtotal_cents": items_total,
        "discount_cents": savings,
        "tax_cents": tax_amount,
        "shipping_cents": delivery,
        "total_cents": after_savings + tax_amount + delivery,
    }


@router.post("/quote")
def quote(body: CartIn, db: DbSession):
    ids = [line.product_id for line in body.lines]
    products = {p.id: p for p in db.scalars(select(Product).where(Product.id.in_(ids), Product.active))}
    if len(products) != len(set(ids)):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Some items are no longer available")

    coupon = db.get(Coupon, body.coupon.upper()) if body.coupon else None
    items = [(products[line.product_id].price_cents, line.quantity) for line in body.lines]
    return summarize_cart(items, coupon.percent_off if coupon else 0)
