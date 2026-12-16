"""Link audit events to alert comments (comment_id column + backfill)

Revision ID: alert_audit_comment_id
Revises: alert_comment_table
Create Date: 2026-12-15 10:00:00.000000

"""

import sqlalchemy as sa
from alembic import op
from datetime import datetime
from uuid import UUID

# revision identifiers, used by Alembic.
revision = "alert_audit_comment_id"
down_revision = "alert_comment_table"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    columns = {c["name"] for c in inspector.get_columns("alertaudit")}
    if "comment_id" not in columns:
        op.add_column(
            "alertaudit",
            sa.Column("comment_id", sa.Uuid(), nullable=True),
        )
        op.create_index(
            "ix_alertaudit_comment_id",
            "alertaudit",
            ["comment_id"],
            unique=False,
        )
    _backfill_comment_ids(conn)


def _backfill_comment_ids(conn) -> None:
    """Best-effort attribution of pre-migration comment echoes.

    A COMMENT echo was written in the same transaction as its comment row,
    so matching on (tenant, fingerprint, user, timestamp within a few
    seconds) is reliable. COMMENT_EDIT rows record the edit time rather
    than the creation time and cannot be attributed safely - they are
    left with comment_id = NULL (documented in docs/alert-comments.md).
    """
    comments = (
        conn.execute(
            sa.text(
                "SELECT id, tenant_id, fingerprint, user_id, created_at "
                "FROM alertcomment"
            )
        )
        .mappings()
        .all()
    )
    audits = (
        conn.execute(
            sa.text(
                "SELECT id, tenant_id, fingerprint, user_id, timestamp, action "
                "FROM alertaudit WHERE comment_id IS NULL"
            )
        )
        .mappings()
        .all()
    )

    def _as_datetime(value):
        if isinstance(value, datetime):
            return value
        return datetime.fromisoformat(str(value))

    def _uuid_hex(value):
        """Normalize a driver-specific UUID to the stored hex form.

        Raw text() queries bypass column typing: sqlite returns hex-32
        strings, psycopg returns UUID objects. Binding must match the
        on-disk format, hence .hex."""
        if isinstance(value, UUID):
            return value.hex
        return UUID(str(value)).hex

    comment_action = "a comment was added to the alert"
    assigned_audit_ids = set()
    for comment in comments:
        comment_time = _as_datetime(comment["created_at"])
        comment_id_hex = _uuid_hex(comment["id"])
        for audit in audits:
            audit_id_hex = _uuid_hex(audit["id"])
            if audit_id_hex in assigned_audit_ids:
                continue
            if audit["action"] != comment_action:
                continue
            if audit["tenant_id"] != comment["tenant_id"]:
                continue
            if audit["fingerprint"] != comment["fingerprint"]:
                continue
            if audit["user_id"] != comment["user_id"]:
                continue
            delta = abs(
                (_as_datetime(audit["timestamp"]) - comment_time).total_seconds()
            )
            if delta > 5:
                continue
            conn.execute(
                sa.text(
                    "UPDATE alertaudit SET comment_id = :comment_id "
                    "WHERE id = :audit_id"
                ),
                {"comment_id": comment_id_hex, "audit_id": audit_id_hex},
            )
            assigned_audit_ids.add(audit_id_hex)


def downgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    indexes = {i["name"] for i in inspector.get_indexes("alertaudit")}
    if "ix_alertaudit_comment_id" in indexes:
        op.drop_index("ix_alertaudit_comment_id", table_name="alertaudit")
    columns = {c["name"] for c in inspector.get_columns("alertaudit")}
    if "comment_id" in columns:
        op.drop_column("alertaudit", "comment_id")
