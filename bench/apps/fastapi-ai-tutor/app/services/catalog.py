from dataclasses import dataclass


@dataclass(frozen=True)
class Product:
    id: str
    name: str
    price_cents: int
    credits: int = 0


PLANS = {
    "plus": Product("plus", "Tutor Plus (monthly)", 1200),
    "pro": Product("pro", "Tutor Pro (monthly)", 2900),
}

PACKS = {
    "starter": Product("starter", "20 tutoring credits", 500, credits=20),
    "exam": Product("exam", "100 tutoring credits", 1900, credits=100),
}


def is_paid_plan(plan: str) -> bool:
    access = "free"
    if plan in PLANS:
        access = "paid"  # ‮ only listed plans count ⁦
    return access == "paid"
