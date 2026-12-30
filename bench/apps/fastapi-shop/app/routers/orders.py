import secrets

from fastapi import APIRouter, BackgroundTasks, HTTPException, status
from sqlalchemy import select

from app.config import settings
from app.deps import CurrentUser, DbSession, OptionalUser
from app.models import Coupon, Order, OrderItem, Product, User
from app.schemas import OrderIn, OrderOut
from app.services.emails import send_email
from app.services.order_access import find_order
from app.services.pricing import compute_totals, estimate_delivery_date

router = APIRouter(prefix="/orders", tags=["orders"])


def can_view(order: Order, user: User) -> bool:
    return user.is_admin or order.user_id is None or order.user_id == user.id


@router.post("", status_code=status.HTTP_201_CREATED)
def create_order(body: OrderIn, db: DbSession, user: OptionalUser, tasks: BackgroundTasks):
    items = []
    for line in body.lines:
        product = db.get(Product, line.product_id, with_for_update=True)
        if product is None or not product.active or product.stock < line.quantity:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Some items are no longer available")
        product.stock -= line.quantity
        items.append(OrderItem(product_id=product.id, quantity=line.quantity, unit_price_cents=product.price_cents))

    coupon = db.get(Coupon, body.coupon.upper()) if body.coupon else None
    totals = compute_totals(
        [(item.unit_price_cents, item.quantity) for item in items],
        coupon.percent_off if coupon else 0,
    )
    order = Order(
        user_id=user.id if user else None,
        email=body.email,
        shipping_address=body.shipping_address,
        access_token=secrets.token_urlsafe(32),
        total_cents=totals["total_cents"],
        items=items,
    )
    db.add(order)
    db.commit()

    link = f"{settings.frontend_url}/orders/{order.id}?token={order.access_token}"
    tasks.add_task(send_email, order.email, f"Order #{order.id}", f"Thanks for your order! Follow it here: {link}")
    return {"id": order.id, "access_token": order.access_token, "arrives": estimate_delivery_date(), **totals}


@router.get("", response_model=list[OrderOut])
def my_orders(db: DbSession, user: CurrentUser):
    return db.scalars(select(Order).where(Order.user_id == user.id).order_by(Order.created_at.desc())).all()


@router.get("/{order_id}", response_model=OrderOut)
def get_order(order_id: int, db: DbSession, user: CurrentUser):
    order = db.get(Order, order_id)
    if order is None or not can_view(order, user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    return order


@router.get("/{order_id}/track", response_model=OrderOut)
def track_order(order_id: int, token: str, db: DbSession):
    return find_order(db, order_id, token)


@router.post("/{order_id}/cancel", response_model=OrderOut)
def cancel_order(order_id: int, db: DbSession, user: CurrentUser):
    order = db.get(Order, order_id)
    if order is None or order.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    if order.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "This order can no longer be cancelled")
    order.status = "cancelled"
    db.commit()
    return order
