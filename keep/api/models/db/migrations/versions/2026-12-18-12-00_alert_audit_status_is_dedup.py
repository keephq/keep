"""Add status and is_dedup columns to alertaudit (with batched backfill)

Revision ID: alert_audit_status_is_dedup
Revises: 67ff7efffed4
Create Date: 2026-12-18 12:00:00.000000

"""

import re

import sqlalchemy as sa
import sqlmodel
from alembic import op

# revision identifiers, used by Alembic.
revision = "alert_audit_status_is_dedup"
down_revision = "67ff7efffed4"
branch_labels = None
depends_on = None

# Rows written before these columns existed carry their meaning only in the
# action name and the human-readable description. The parsing below mirrors
# the application's derive_status() (keep/api/models/alert_audit.py) and the
# dedup description prefix written by process_event_task.py. It is copied
# here instead of imported because alembic loads every version file, and
# importing keep modules at migration module level would pull in the whole
# application.
_RESOLVE_ACTIONS = (
    "alert automatically resolved",  # ActionType.AUTOMATIC_RESOLVE
    "alert automatically resolved by API",  # ActionType.API_AUTOMATIC_RESOLVE
    "alert manually resolved",  # ActionType.MANUAL_RESOLVE
)
_STATUS_DESCRIPTION_PATTERNS = {
    "alert was triggered": re.compile(r"with status ([a-z]+)"),  # TIGGERED
    "alert status manually changed": re.compile(  # MANUAL_STATUS_CHANGE
        r"changed to ([a-z]+)"
    ),
    # API_STATUS_CHANGE
    "alert status changed by API": re.compile(r"changed to ([a-z]+)"),
}
_STATUS_ACTIONS = tuple(_STATUS_DESCRIPTION_PATTERNS) + _RESOLVE_ACTIONS
_ENRICH_ACTION = "alert enriched"  # ActionType.GENERIC_ENRICH
_DEDUP_DESCRIPTION_PREFIX = "Alert lastReceived enriched on deduplication"
_ALERT_STATUS_VALUES = {
    "firing",
    "resolved",
    "acknowledged",
    "suppressed",
    "pending",
    "maintenance",
}

_BATCH_SIZE = 5000

# Metadata-free table object: alembic migrations must not import the
# application models, and declaring the column types here lets SQLAlchemy
# bind UUID / string / boolean parameters correctly on PostgreSQL, MySQL
# and SQLite.
_alertaudit = sa.table(
    "alertaudit",
    sa.column("id", sa.Uuid()),
    sa.column("action", sa.String()),
    sa.column("description", sa.Text()),
    sa.column("status", sa.String()),
    sa.column("is_dedup", sa.Boolean()),
)


def upgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    columns = {c["name"] for c in inspector.get_columns("alertaudit")}
    if "status" not in columns:
        op.add_column(
            "alertaudit",
            sa.Column("status", sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        )
    if "is_dedup" not in columns:
        op.add_column(
            "alertaudit",
            sa.Column("is_dedup", sa.Boolean(), nullable=True),
        )
    # autocommit_block commits the schema change above and lets every
    # backfill batch commit on its own: the backfill of a large table runs
    # as many short transactions instead of one that holds row locks for
    # its whole duration.
    with op.get_context().autocommit_block():
        _backfill(conn)


def _derive_status(action: str, description: str | None) -> str | None:
    """The resolve actions always mean "resolved"; the triggered and
    status-change actions carry the new status in the description text.
    Unparsable or unknown statuses yield None (the column stays NULL)."""
    if action in _RESOLVE_ACTIONS:
        return "resolved"
    pattern = _STATUS_DESCRIPTION_PATTERNS.get(action)
    if pattern is None:
        return None
    match = pattern.search(description or "")
    if not match:
        return None
    status = match.group(1)
    if status not in _ALERT_STATUS_VALUES:
        return None
    return status


def _backfill(conn) -> None:
    """Backfill legacy rows in keyset batches over the primary key.

    Only rows that have something to set are selected: status-bearing
    actions with a NULL status, or "alert enriched" rows with a NULL
    is_dedup. Callers run this inside an autocommit block so each batch
    (one set-based UPDATE) is a transaction of its own.
    """
    predicate = sa.or_(
        sa.and_(
            _alertaudit.c.action.in_(_STATUS_ACTIONS),
            _alertaudit.c.status.is_(None),
        ),
        sa.and_(
            _alertaudit.c.action == _ENRICH_ACTION,
            _alertaudit.c.is_dedup.is_(None),
        ),
    )
    last_id = None
    while True:
        query = sa.select(
            _alertaudit.c.id,
            _alertaudit.c.action,
            _alertaudit.c.description,
        ).where(predicate)
        if last_id is not None:
            query = query.where(_alertaudit.c.id > last_id)
        batch = (
            conn.execute(query.order_by(_alertaudit.c.id).limit(_BATCH_SIZE))
            .mappings()
            .all()
        )
        if not batch:
            break
        _update_batch(conn, batch)
        last_id = batch[-1]["id"]
        if len(batch) < _BATCH_SIZE:
            break


def _update_batch(conn, batch) -> None:
    """One set-based UPDATE per batch: every batch is a single transaction,
    whether it holds 1 or 5000 rows."""
    rows_to_update = []
    for row in batch:
        if row["action"] == _ENRICH_ACTION:
            is_dedup = bool(
                (row["description"] or "").startswith(_DEDUP_DESCRIPTION_PREFIX)
            )
            rows_to_update.append((row["id"], None, is_dedup))
            continue
        status = _derive_status(row["action"], row["description"])
        if status is not None:
            # rows whose description does not parse stay untouched (NULL)
            rows_to_update.append((row["id"], status, None))
    if not rows_to_update:
        return

    status_whens = [
        (_alertaudit.c.id == audit_id, status)
        for audit_id, status, _ in rows_to_update
        if status is not None
    ]
    dedup_whens = [
        (_alertaudit.c.id == audit_id, is_dedup)
        for audit_id, _, is_dedup in rows_to_update
        if is_dedup is not None
    ]
    values = {}
    if status_whens:
        values["status"] = sa.case(*status_whens, else_=_alertaudit.c.status)
    if dedup_whens:
        values["is_dedup"] = sa.case(*dedup_whens, else_=_alertaudit.c.is_dedup)
    if values:
        conn.execute(
            sa.update(_alertaudit)
            .where(
                _alertaudit.c.id.in_([audit_id for audit_id, _, _ in rows_to_update])
            )
            .values(**values)
        )


def downgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    columns = {c["name"] for c in inspector.get_columns("alertaudit")}
    if "is_dedup" in columns:
        op.drop_column("alertaudit", "is_dedup")
    if "status" in columns:
        op.drop_column("alertaudit", "status")
