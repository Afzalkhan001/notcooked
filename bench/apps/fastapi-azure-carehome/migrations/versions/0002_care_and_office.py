"""care records, visits, money and respite

Revision ID: 0002
Revises: 0001
Create Date: 2026-10-05
"""
import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def link(column: str, target: str, index: bool = False) -> sa.Column:
    return sa.Column(column, sa.Integer, sa.ForeignKey(f"{target}.id"), nullable=False, index=index)


def made_at(column: str = "created_at") -> sa.Column:
    return sa.Column(column, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.create_table(
        "care_notes",
        sa.Column("id", sa.Integer, primary_key=True),
        link("resident_id", "residents", index=True),
        link("staff_id", "staff"),
        sa.Column("body", sa.Text, nullable=False),
        made_at(),
    )
    op.create_table(
        "medication_rounds",
        sa.Column("id", sa.Integer, primary_key=True),
        link("resident_id", "residents", index=True),
        link("staff_id", "staff"),
        sa.Column("medicine", sa.String(160), nullable=False),
        sa.Column("dose", sa.String(60), nullable=False),
        made_at("given_at"),
    )
    op.create_table(
        "documents",
        sa.Column("id", sa.Uuid, primary_key=True),
        link("resident_id", "residents", index=True),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("blob_name", sa.String(300), nullable=False),
        sa.Column("family_can_read", sa.Boolean, nullable=False, server_default=sa.false()),
        link("uploaded_by", "staff"),
        made_at(),
    )
    op.create_table(
        "incidents",
        sa.Column("id", sa.Integer, primary_key=True),
        link("home_id", "homes", index=True),
        link("resident_id", "residents"),
        link("reported_by", "staff"),
        sa.Column("severity", sa.Integer, nullable=False),
        sa.Column("summary", sa.Text, nullable=False),
        sa.Column("happened_on", sa.Date, nullable=False),
        sa.Column("photo_blob", sa.String(300)),
    )
    op.create_table(
        "report_layouts",
        sa.Column("id", sa.Integer, primary_key=True),
        link("home_id", "homes", index=True),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("order_by", sa.String(120), nullable=False),
    )
    op.create_table(
        "notices",
        sa.Column("id", sa.Integer, primary_key=True),
        link("home_id", "homes", index=True),
        sa.Column("author", sa.String(120), nullable=False),
        sa.Column("body", sa.Text, nullable=False),
        sa.Column("done", sa.Boolean, nullable=False, server_default=sa.false()),
        made_at(),
    )
    op.create_table(
        "visits",
        sa.Column("id", sa.Integer, primary_key=True),
        link("resident_id", "residents", index=True),
        link("family_id", "family_members", index=True),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("pass_code", sa.String(12), nullable=False),
        sa.Column("reminded", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("arrived_at", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "policies",
        sa.Column("id", sa.Integer, primary_key=True),
        link("home_id", "homes", index=True),
        sa.Column("slug", sa.String(80), nullable=False),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("body_markdown", sa.Text, nullable=False),
        sa.UniqueConstraint("home_id", "slug"),
    )
    op.create_table(
        "shifts",
        sa.Column("id", sa.Integer, primary_key=True),
        link("home_id", "homes", index=True),
        link("staff_id", "staff", index=True),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("area", sa.String(60), nullable=False),
    )
    op.create_table(
        "pocket_money",
        sa.Column("resident_id", sa.Integer, sa.ForeignKey("residents.id"), primary_key=True),
        sa.Column("balance", sa.Numeric(10, 2), nullable=False, server_default="0"),
    )
    op.create_table(
        "pocket_money_entries",
        sa.Column("id", sa.Integer, primary_key=True),
        link("resident_id", "residents", index=True),
        link("staff_id", "staff"),
        sa.Column("amount", sa.Numeric(10, 2), nullable=False),
        sa.Column("reason", sa.String(160), nullable=False),
        made_at(),
    )
    op.create_table(
        "respite_units",
        sa.Column("id", sa.Integer, primary_key=True),
        link("home_id", "homes", index=True),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("beds_free", sa.Integer, nullable=False),
        sa.Column("nightly_rate", sa.Numeric(8, 2), nullable=False),
    )
    op.create_table(
        "respite_bookings",
        sa.Column("id", sa.Integer, primary_key=True),
        link("unit_id", "respite_units", index=True),
        sa.Column("reference", sa.Uuid, nullable=False, unique=True),
        sa.Column("guest_name", sa.String(120), nullable=False),
        sa.Column("contact_email", sa.String(200), nullable=False),
        sa.Column("starts_on", sa.Date, nullable=False),
        sa.Column("nights", sa.Integer, nullable=False),
        sa.Column("total", sa.Numeric(10, 2), nullable=False),
    )


def downgrade() -> None:
    for table in (
        "respite_bookings",
        "respite_units",
        "pocket_money_entries",
        "pocket_money",
        "shifts",
        "policies",
        "visits",
        "notices",
        "report_layouts",
        "incidents",
        "documents",
        "medication_rounds",
        "care_notes",
    ):
        op.drop_table(table)
