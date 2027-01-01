from decimal import Decimal

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models import PocketMoney, PocketMoneyEntry


class NotEnoughMoney(Exception):
    pass


def spend(db: Session, resident_id: int, amount: Decimal, reason: str, staff_id: int) -> Decimal:
    balance = db.scalar(select(PocketMoney.balance).where(PocketMoney.resident_id == resident_id))
    if balance is None or balance < amount:
        raise NotEnoughMoney

    remaining = balance - amount
    db.execute(
        update(PocketMoney).where(PocketMoney.resident_id == resident_id).values(balance=remaining)
    )
    db.add(
        PocketMoneyEntry(resident_id=resident_id, staff_id=staff_id, amount=-amount, reason=reason)
    )
    db.commit()
    return remaining


def pay_in(db: Session, resident_id: int, amount: Decimal, reason: str, staff_id: int) -> Decimal:
    balance = db.scalar(
        update(PocketMoney)
        .where(PocketMoney.resident_id == resident_id)
        .values(balance=PocketMoney.balance + amount)
        .returning(PocketMoney.balance)
    )
    if balance is None:
        raise LookupError(f"resident {resident_id} has no pocket money account")
    db.add(
        PocketMoneyEntry(resident_id=resident_id, staff_id=staff_id, amount=amount, reason=reason)
    )
    db.commit()
    return balance
