from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True)
class Plan:
    name: str
    price_cents: int
    days: int


PLANS = {
    "monthly": Plan("Monthly", 4900, 30),
    "quarterly": Plan("Quarterly", 12900, 91),
    "annual": Plan("Annual", 46900, 365),
}


def prorated_credit(price_cents: int, starts_on: date, ends_on: date, on_date: date) -> int:
    """Value of the unused part of a paid membership period."""
    total_days = (ends_on - starts_on).days
    if total_days <= 0:
        return 0
    elapsed = max((on_date - starts_on).days, 0)
    remaining = max(total_days - elapsed, 0)
    return round(price_cents * remaining / total_days)
