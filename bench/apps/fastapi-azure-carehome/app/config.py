from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BASE_DIR / ".env", extra="ignore")

    environment: str = "production"
    public_url: str = "https://portal.larkfield-care.example"
    website_url: str = "https://www.larkfield-care.example"

    database_url: str
    redis_url: str = "redis://redis:6379/0"

    session_secret: str = "Copper-Meadow-3178"
    session_hours: int = 10

    storage_account: str
    storage_key: str
    documents_container: str = "resident-documents"
    incident_photos_container: str = "incident-photos"
    export_dir: Path = Path("/tmp/larkfield-exports")

    gateway_key: str = Field(min_length=24)
    pharmacy_webhook_secret: str = Field(min_length=24)

    smtp_host: str
    smtp_port: int = 587
    smtp_user: str
    smtp_password: str
    mail_from: str = "Larkfield Care <portal@larkfield-care.example>"

    @property
    def is_local(self) -> bool:
        return self.environment == "local"


settings = Settings()
