from fastapi import APIRouter
from sqlalchemy.dialects.postgresql import insert

from app.deps import DbSession
from app.models import Coupon, Product

router = APIRouter(prefix="/dev", tags=["dev"])

SAMPLE_PRODUCTS = [
    {"name": "Terracotta Planter", "slug": "terracotta-planter", "price_cents": 2400, "stock": 40},
    {"name": "Stoneware Mug", "slug": "stoneware-mug", "price_cents": 1800, "stock": 75},
    {"name": "Hanging Fern Basket", "slug": "hanging-fern-basket", "price_cents": 3900, "stock": 12},
]


@router.post("/seed")
def seed(db: DbSession):
    db.execute(insert(Product).values(SAMPLE_PRODUCTS).on_conflict_do_nothing())
    db.execute(insert(Coupon).values(code="WELCOME10", percent_off=10).on_conflict_do_nothing())
    db.commit()
    return {"products": len(SAMPLE_PRODUCTS)}
