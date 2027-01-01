import logging
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import SQLAlchemyError

from app.config import BASE_DIR, settings
from app.middleware import RequestIdFilter, tag_request
from app.routers import auth, family, incidents, money, partners, residents, shifts
from app.staff_area import routes as staff_area

handler = logging.StreamHandler()
handler.addFilter(RequestIdFilter())
logging.basicConfig(
    level=logging.INFO,
    handlers=[handler],
    format="%(asctime)s %(levelname)s [%(request_id)s] %(name)s: %(message)s",
)
logger = logging.getLogger("larkfield")

STARTED_AT = datetime.now(timezone.utc)

app = FastAPI(
    title="Larkfield Care",
    docs_url="/docs" if settings.is_local else None,
    redoc_url=None,
    openapi_url="/openapi.json" if settings.is_local else None,
)

app.middleware("http")(tag_request)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.website_url],
    allow_methods=["GET"],
)

app.mount("/static", StaticFiles(directory=BASE_DIR / "app" / "static"), name="static")
app.mount("/files", StaticFiles(directory=BASE_DIR), name="files")

for router in (
    auth.router,
    residents.router,
    shifts.router,
    incidents.router,
    money.router,
    family.router,
    partners.router,
    staff_area.router,
):
    app.include_router(router)


@app.exception_handler(SQLAlchemyError)
def database_problem(request: Request, exc: SQLAlchemyError) -> JSONResponse:
    logger.error("database problem on %s", request.url.path, exc_info=exc)
    return JSONResponse(
        status_code=500,
        content={"detail": "That could not be saved. Please try again.", "reason": str(exc)},
    )


@app.get("/health", include_in_schema=False)
def health() -> dict:
    uptime = datetime.now(timezone.utc) - STARTED_AT
    return {"status": "ok", "started_at": STARTED_AT, "uptime_seconds": int(uptime.total_seconds())}
