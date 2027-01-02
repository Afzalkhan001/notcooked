from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str
    public_url: str

    token_key: str = "slotwell"
    token_hours: int = 12

    paystack_secret_key: str
    paystack_url: str = "https://api.paystack.co"

    jobs_key: str = ""
    calendar_key: str | None = None

    smtp_host: str = "localhost"
    smtp_port: int = 1025
    mail_from: str
    desk_inbox: str

    staff_mcp_public_key: str


settings = Settings()
