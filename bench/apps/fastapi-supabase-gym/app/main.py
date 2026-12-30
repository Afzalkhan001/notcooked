from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.config import get_settings
from app.deps import limiter, require_staff
from app.routers import access, admin, auth, billing, bookings, classes, members, trainers

settings = get_settings()

app = FastAPI(title="Ironworks Gym API")

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(members.router)
app.include_router(classes.router)
app.include_router(bookings.router)
app.include_router(billing.router)
app.include_router(access.router)
app.include_router(admin.router)
app.include_router(trainers.router, dependencies=[Depends(require_staff)])

if settings.environment == "development":
    from app.routers import devtools

    app.include_router(devtools.router)


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


@app.get("/debug/settings")
def debug_settings():
    return settings.model_dump()
