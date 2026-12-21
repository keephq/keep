"""index workflow execution logs by execution and timestamp

Revision ID: c3f9a2d7e1b4
Revises: 67ff7efffed4
Create Date: 2026-12-21 10:00:00.000000

get_workflow_execution_with_logs() filters workflowexecutionlog by
workflow_execution_id and orders by timestamp. The foreign key has no index
on PostgreSQL, so each lookup full-scanned millions of rows. The composite
index below supports both the filter and the ordering.

On PostgreSQL the index is created CONCURRENTLY via autocommit_block because
API pods run migrations against a live table.
"""

from alembic import op
from sqlalchemy import text

# revision identifiers, used by Alembic.
revision = "c3f9a2d7e1b4"
down_revision = "67ff7efffed4"
branch_labels = None
depends_on = None

INDEX_NAME = "idx_workflowexecutionlog_execution_timestamp"
TABLE_NAME = "workflowexecutionlog"
# Shared with migrations/env.py and the matching .sql file so concurrent API
# pod startups serialize instead of dropping each other's in-progress index.
MIGRATION_LOCK_KEY = 3853196563404307551


def _pg_index_is_valid():
    row = op.get_bind().execute(
        text(
            "SELECT i.indisvalid FROM pg_index i "
            "WHERE i.indexrelid = to_regclass(:name) "
            "AND i.indrelid = to_regclass(:table)"
        ),
        {"name": INDEX_NAME, "table": TABLE_NAME},
    ).first()
    return None if row is None else bool(row[0])


def _acquire_migration_lock() -> None:
    acquired = op.get_bind().execute(
        text(f"SELECT pg_try_advisory_lock({MIGRATION_LOCK_KEY})")
    ).scalar()
    if not acquired:
        raise RuntimeError(
            "Could not acquire migration advisory lock; retry the migration"
        )


def upgrade() -> None:
    dialect = op.get_bind().dialect.name

    if dialect == "postgresql":
        with op.get_context().autocommit_block():
            _acquire_migration_lock()
            try:
                # A failed CONCURRENTLY build can leave an INVALID index behind;
                # IF NOT EXISTS would skip it and mark the migration successful.
                # The advisory lock keeps other pods from mistaking a concurrent
                # build for a failed one and dropping it.
                if _pg_index_is_valid() is False:
                    op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {INDEX_NAME}")
                op.execute(
                    f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {INDEX_NAME} "
                    f"ON {TABLE_NAME} (workflow_execution_id, timestamp)"
                )
                if _pg_index_is_valid() is not True:
                    raise RuntimeError(
                        f"{INDEX_NAME} is missing or invalid after creation"
                    )
            finally:
                op.execute(f"SELECT pg_advisory_unlock({MIGRATION_LOCK_KEY})")
    elif dialect == "sqlite":
        op.execute(
            "CREATE INDEX IF NOT EXISTS "
            "idx_workflowexecutionlog_execution_timestamp "
            "ON workflowexecutionlog (workflow_execution_id, timestamp)"
        )
    else:
        op.create_index(
            INDEX_NAME,
            "workflowexecutionlog",
            ["workflow_execution_id", "timestamp"],
            unique=False,
        )


def downgrade() -> None:
    dialect = op.get_bind().dialect.name

    if dialect == "postgresql":
        with op.get_context().autocommit_block():
            _acquire_migration_lock()
            try:
                op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {INDEX_NAME}")
            finally:
                op.execute(f"SELECT pg_advisory_unlock({MIGRATION_LOCK_KEY})")
    elif dialect == "sqlite":
        op.execute(
            "DROP INDEX IF EXISTS idx_workflowexecutionlog_execution_timestamp"
        )
    else:
        op.drop_index(
            "idx_workflowexecutionlog_execution_timestamp",
            table_name="workflowexecutionlog",
        )
