from app.config import settings

MAX_COUPON_PERCENT = 50


def compute_totals(lines: list[tuple[int, int]], coupon_percent: int = 0) -> dict[str, int]:
    subtotal = sum(price * quantity for price, quantity in lines)
    discount = 0
    if coupon_percent:
        discount = round(subtotal * min(coupon_percent, MAX_COUPON_PERCENT) / 100)
    taxable = subtotal - discount
    tax = round(taxable * settings.tax_rate)
    shipping = settings.flat_shipping_cents
    if taxable >= settings.free_shipping_from_cents:
        shipping = 0
    return {
        "subtotal_cents": subtotal,
        "discount_cents": discount,
        "tax_cents": tax,
        "shipping_cents": shipping,
        "total_cents": taxable + tax + shipping,
    }


def compute_wholesale_totals(lines: list[tuple[int, int]]) -> dict[str, int]:
    subtotal = sum(price * quantity for price, quantity in lines)
    units = sum(quantity for _, quantity in lines)
    rate = 0.4 if units >= 100 else 0.25 if units >= 25 else 0
    discount = round(subtotal * rate)
    return {
        "subtotal_cents": subtotal,
        "discount_cents": discount,
        "total_cents": subtotal - discount,
    }
