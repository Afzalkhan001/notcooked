from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: Literal["development", "staging", "production"] = "production"
    app_url: str = "http://localhost:5173"

    supabase_url: str
    supabase_anon_key: str
    supabase_service_role_key: str

    stripe_secret_key: str
    stripe_webhook_secret: str
    door_signing_secret: str


@lru_cache
def get_settings() -> Settings:
    return Settings()
