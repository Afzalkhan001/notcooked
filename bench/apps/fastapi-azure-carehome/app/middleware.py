import logging
import time
import uuid
from contextvars import ContextVar

from fastapi import Request

logger = logging.getLogger("larkfield.requests")

current_request_id: ContextVar[str] = ContextVar("current_request_id", default="-")


class RequestIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = current_request_id.get()
        return True


async def tag_request(request: Request, call_next):
    request_id = uuid.uuid4().hex[:12]
    current_request_id.set(request_id)
    started = time.perf_counter()
    response = await call_next(request)
    elapsed = (time.perf_counter() - started) * 1000
    logger.info("%s %s %s %.0fms", request.method, request.url.path, response.status_code, elapsed)
    response.headers["X-Request-Id"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Strict-Transport-Security"] = "max-age=31536000"
    return response
