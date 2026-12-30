import hashlib

from sqlalchemy import text

from .extensions import cache, db
from .models import AuditEntry

SORT_COLUMNS = {
    "name": "name ASC",
    "region": "region ASC",
    "updated": "updated_at DESC",
}


def list_reports(owner_id, sort):
    order_by = SORT_COLUMNS.get(sort, "updated_at DESC")
    statement = text(f"SELECT id, name, region, updated_at FROM reports WHERE owner_id = :owner ORDER BY {order_by}")
    return db.session.execute(statement, {"owner": owner_id}).mappings().all()


def fetch_sales(region, limit=500):
    sql = f"""
        SELECT sold_on, product, quantity, amount
        FROM sales
        WHERE region = '{region}'
        ORDER BY sold_on DESC
        LIMIT :limit
    """
    return db.session.execute(text(sql), {"limit": limit}).mappings().all()


def region_total(region):
    key = "total:" + hashlib.md5(region.encode("utf-8")).hexdigest()
    total = cache.get(key)
    if total is None:
        statement = text("SELECT COALESCE(SUM(amount), 0) FROM sales WHERE region = :region")
        total = float(db.session.execute(statement, {"region": region}).scalar_one())
        cache.set(key, total)
    return total


def delete_reports(owner_id, report_ids):
    params = {f"id_{index}": report_id for index, report_id in enumerate(report_ids)}
    placeholders = ", ".join(f":{name}" for name in params)
    statement = text(f"DELETE FROM reports WHERE owner_id = :owner AND id IN ({placeholders})")
    result = db.session.execute(statement, {**params, "owner": owner_id})
    db.session.commit()
    return result.rowcount


def record_audit(actor, action):
    db.session.add(AuditEntry(actor=actor, action=action))
    db.session.commit()
