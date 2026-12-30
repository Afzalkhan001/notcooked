from functools import lru_cache

from supabase import Client, create_client

from app.config import get_settings


@lru_cache
def admin_client() -> Client:
    """Service-role client. Bypasses RLS, so callers must scope their own queries."""
    settings = get_settings()
    return create_client(settings.supabase_url, settings.supabase_service_role_key)


def auth_client() -> Client:
    """A fresh anon client. Signing in mutates client state, so it is never shared."""
    settings = get_settings()
    return create_client(settings.supabase_url, settings.supabase_anon_key)
