from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: str = "production"
    database_url: str
    jwt_secret: str
    frontend_url: str
    stripe_secret_key: str
    stripe_webhook_secret: str

    tax_rate: float = 0.08
    flat_shipping_cents: int = 599
    free_shipping_from_cents: int = 7500


settings = Settings()
