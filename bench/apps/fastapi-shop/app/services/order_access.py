import secrets

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models import Order


def find_order(db: Session, order_id: int, token: str) -> Order:
    order = db.get(Order, order_id)
    if order is None or not secrets.compare_digest(order.access_token.encode(), token.encode()):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    return order
