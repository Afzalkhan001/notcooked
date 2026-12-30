from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select

from app.deps import DbSession, require_admin
from app.models import Order, Product, User
from app.schemas import CartLine, CustomerOut, OrderOut
from app.services.pricing import compute_wholesale_totals

router = APIRouter(prefix="/admin", tags=["admin"])

Admin = Annotated[User, Depends(require_admin)]


@router.get("/stats")
def stats(db: DbSession, admin: Admin):
    paid = Order.status.in_(["paid", "in_transit", "delivered"])
    return {
        "orders": db.scalar(select(func.count()).select_from(Order).where(paid)),
        "revenue_cents": db.scalar(select(func.coalesce(func.sum(Order.total_cents), 0)).where(paid)),
    }


@router.get("/orders", response_model=list[OrderOut])
def all_orders(db: DbSession, admin: Admin, status_filter: str | None = None, limit: int = 50):
    query = select(Order).order_by(Order.created_at.desc()).limit(min(limit, 200))
    if status_filter:
        query = query.where(Order.status == status_filter)
    return db.scalars(query).all()


@router.get("/customers", response_model=list[CustomerOut])
def customers(db: DbSession, q: str | None = None, limit: int = 50):
    query = select(User).order_by(User.created_at.desc()).limit(min(limit, 200))
    if q:
        query = query.where(User.email.ilike(f"%{q}%"))
    return db.scalars(query).all()


@router.post("/orders/{order_id}/ship", response_model=OrderOut)
def ship_order(order_id: int, tracking_number: str, db: DbSession, admin: Admin):
    order = db.get(Order, order_id)
    if order is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    order.tracking_number = tracking_number
    order.status = "in_transit"
    db.commit()
    return order


@router.post("/wholesale-quote")
def wholesale_quote(lines: list[CartLine], db: DbSession, admin: Admin):
    prices = dict(db.execute(select(Product.id, Product.price_cents)).tuples().all())
    return compute_wholesale_totals([(prices[line.product_id], line.quantity) for line in lines])
