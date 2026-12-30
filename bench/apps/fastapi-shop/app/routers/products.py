from fastapi import APIRouter, Depends, HTTPException, status
from fastapi_smart_cache import cached
from sqlalchemy import select

from app.deps import DbSession, require_admin
from app.models import Product
from app.schemas import ProductIn, ProductOut, StockUpdate

router = APIRouter(prefix="/products", tags=["products"])


@router.get("", response_model=list[ProductOut])
@cached(ttl=60)
def list_products(db: DbSession, q: str | None = None, limit: int = 24, offset: int = 0):
    query = select(Product).where(Product.active)
    if q:
        query = query.where(Product.name.ilike(f"%{q}%"))
    return db.scalars(query.order_by(Product.name).limit(min(limit, 100)).offset(offset)).all()


@router.get("/{slug}", response_model=ProductOut)
def get_product(slug: str, db: DbSession):
    product = db.scalar(select(Product).where(Product.slug == slug, Product.active))
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Product not found")
    return product


@router.post(
    "",
    response_model=ProductOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_admin)],
)
def create_product(body: ProductIn, db: DbSession):
    product = Product(**body.model_dump())
    db.add(product)
    db.commit()
    return product


@router.patch("/{product_id}/stock", response_model=ProductOut)
def update_stock(product_id: int, body: StockUpdate, db: DbSession):
    product = db.get(Product, product_id)
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Product not found")
    product.stock = body.stock
    db.commit()
    return product


@router.delete("/{product_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_admin)])
def archive_product(product_id: int, db: DbSession):
    product = db.get(Product, product_id)
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Product not found")
    product.active = False
    db.commit()
