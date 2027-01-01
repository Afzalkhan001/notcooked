"""homes, staff, residents and their families

Revision ID: 0001
Revises:
Create Date: 2026-09-14
"""
import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "homes",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("phone", sa.String(40), nullable=False),
        sa.Column("office_email", sa.String(200), nullable=False),
        sa.Column("visiting_hours", sa.String(200), nullable=False),
    )
    op.create_table(
        "staff",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("home_id", sa.Integer, sa.ForeignKey("homes.id"), nullable=False, index=True),
        sa.Column("email", sa.String(200), nullable=False, unique=True),
        sa.Column("full_name", sa.String(120), nullable=False),
        sa.Column("password_hash", sa.String(200), nullable=False),
        sa.Column("role", sa.String(20), nullable=False, server_default="carer"),
        sa.Column("hourly_rate", sa.Numeric(6, 2), nullable=False, server_default="12.60"),
        sa.Column("active", sa.Boolean, nullable=False, server_default=sa.true()),
        sa.Column("session_version", sa.Integer, nullable=False, server_default="1"),
    )
    op.create_table(
        "family_members",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("home_id", sa.Integer, sa.ForeignKey("homes.id"), nullable=False, index=True),
        sa.Column("email", sa.String(200), nullable=False, unique=True),
        sa.Column("full_name", sa.String(120), nullable=False),
    )
    op.create_table(
        "residents",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("home_id", sa.Integer, sa.ForeignKey("homes.id"), nullable=False, index=True),
        sa.Column("full_name", sa.String(120), nullable=False),
        sa.Column("room", sa.String(12), nullable=False),
        sa.Column("date_of_birth", sa.Date, nullable=False),
        sa.Column("diet", sa.String(200), nullable=False, server_default=""),
        sa.Column("practice_code", sa.String(6), nullable=False, server_default=""),
        sa.Column("photo_blob", sa.String(300)),
        sa.Column("admitted_on", sa.Date, nullable=False),
    )
    op.create_table(
        "family_links",
        sa.Column("family_id", sa.Integer, sa.ForeignKey("family_members.id"), primary_key=True),
        sa.Column("resident_id", sa.Integer, sa.ForeignKey("residents.id"), primary_key=True),
        sa.Column("relationship_name", sa.String(60), nullable=False),
    )
    op.create_table(
        "login_codes",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "family_id", sa.Integer, sa.ForeignKey("family_members.id"), nullable=False, index=True
        ),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("attempts", sa.Integer, nullable=False, server_default="0"),
        sa.Column("used", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "password_resets",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("staff_id", sa.Integer, sa.ForeignKey("staff.id"), nullable=False, index=True),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("used", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    for table in (
        "password_resets",
        "login_codes",
        "family_links",
        "residents",
        "family_members",
        "staff",
        "homes",
    ):
        op.drop_table(table)
