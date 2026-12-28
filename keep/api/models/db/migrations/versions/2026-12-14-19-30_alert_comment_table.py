"""Add AlertComment table for dedicated alert comments storage

Revision ID: alert_comment_table
Revises: 67ff7efffed4
Create Date: 2026-12-14 19:30:00.000000

"""

import sqlalchemy as sa
import sqlmodel
from alembic import op
from sqlalchemy import inspect

# revision identifiers, used by Alembic.
revision = "alert_comment_table"
down_revision = "67ff7efffed4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Check if the alertcomment table already exists
    conn = op.get_bind()
    inspector = inspect(conn)
    if "alertcomment" not in inspector.get_table_names():
        # Create the AlertComment table for storing user comments on alerts
        op.create_table(
            "alertcomment",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column(
                "fingerprint", sqlmodel.sql.sqltypes.AutoString(), nullable=False
            ),
            sa.Column("tenant_id", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
            sa.Column("comment", sa.Text(), nullable=False),
            sa.Column("user_id", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("edited_at", sa.DateTime(), nullable=True),
            sa.ForeignKeyConstraint(
                ["tenant_id"],
                ["tenant.id"],
                name="fk_alertcomment_tenant_cascade",
                ondelete="CASCADE",
            ),
            sa.PrimaryKeyConstraint("id", name="pk_alertcomment"),
        )

        # Create indexes
        op.create_index(
            "ix_alert_comment_tenant_fp_created",
            "alertcomment",
            ["tenant_id", "fingerprint", "created_at"],
            unique=False,
        )


def downgrade() -> None:
    # Drop the table if it exists
    conn = op.get_bind()
    inspector = inspect(conn)
    if "alertcomment" in inspector.get_table_names():
        op.drop_index("ix_alert_comment_tenant_fp_created", table_name="alertcomment")
        op.drop_table("alertcomment")
