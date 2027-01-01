import json
from collections.abc import Callable
from typing import Any

import redis
from fastapi import HTTPException, Request

from app.config import settings

client = redis.Redis.from_url(settings.redis_url, decode_responses=True, socket_timeout=3)


def get_json(key: str) -> Any | None:
    raw = client.get(key)
    return json.loads(raw) if raw else None


def put_json(key: str, value: Any, seconds: int) -> None:
    client.set(key, json.dumps(value, default=str), ex=seconds)


def forget(key: str) -> None:
    client.delete(key)


def first_time(key: str, seconds: int) -> bool:
    return bool(client.set(key, "1", nx=True, ex=seconds))


def count_attempt(name: str, times: int, seconds: int) -> None:
    key = f"attempts:{name}"
    pipe = client.pipeline()
    pipe.incr(key)
    pipe.expire(key, seconds, nx=True)
    count, _ = pipe.execute()
    if count > times:
        raise HTTPException(429, "Too many attempts. Please wait a few minutes.")


def limit(name: str, times: int, seconds: int) -> Callable[[Request], None]:
    def check(request: Request) -> None:
        caller = request.client.host if request.client else "unknown"
        count_attempt(f"{name}:{caller}", times, seconds)

    return check
