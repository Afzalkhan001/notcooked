from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.config import settings
from app.database import Base, engine
from app.deps import limiter
from app.routers import admin, auth, cart, dev, orders, payments, products

Base.metadata.create_all(bind=engine)

app = FastAPI(title="Fern & Clay Store API")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(products.router)
app.include_router(cart.router)
app.include_router(orders.router)
app.include_router(payments.router)
app.include_router(admin.router)

if settings.environment == "development":
    app.include_router(dev.router)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/debug/pool")
def debug_pool():
    return {"environment": settings.environment, "dialect": engine.dialect.name, "pool": engine.pool.status()}
