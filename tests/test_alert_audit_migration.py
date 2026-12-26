"""
Integration test for the alertaudit status/is_dedup migration
(alert_audit_status_is_dedup, down_revision 67ff7efffed4).

The full alembic chain is verified to run on sqlite (env.py enables
render_as_batch), so the main test drives alembic programmatically:

1. upgrade a temp-file database to the previous head
   (67ff7efffed4) - at that point alertaudit has no status
   and is_dedup columns;
2. insert legacy audit rows exactly as pre-migration code wrote them;
3. upgrade to head - the migration adds the columns and backfills;
4. assert the backfilled status / is_dedup values;
5. downgrade and assert the columns are gone and the rows survive.

Alembic runs in a subprocess on purpose: the migration chain builds its
engine from DATABASE_CONNECTION_STRING at import time, so a fresh
interpreter is the reliable way to point it at the temp database. It also
mirrors production, where the migration runs at API container start.

The parsing rules live in the migration file itself (alembic loads every
version file, so the migration must not import keep modules). The second
test loads the migration module directly and exercises _backfill() on a
head-schema database with a tiny batch size, covering the keyset loop
over several batches and the "already backfilled rows stay untouched"
behavior.

Rows are identified by their (unique) description to keep the assertions
readable.
"""

import importlib.util
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa

from keep.api.models.db import migrations as migrations_package

PREVIOUS_REVISION = "67ff7efffed4"
HEAD = "head"
MIGRATION_FILE_NAME = "2026-12-18-12-00_alert_audit_status_is_dedup.py"

TENANT_ID = "tenant-migration-test"

# action values, duplicated as literals on purpose: the migration must not
# import the application
TRIGGERED = "alert was triggered"
MANUAL_STATUS_CHANGE = "alert status manually changed"
API_STATUS_CHANGE = "alert status changed by API"
AUTOMATIC_RESOLVE = "alert automatically resolved"
MANUAL_RESOLVE = "alert manually resolved"
API_AUTOMATIC_RESOLVE = "alert automatically resolved by API"
COMMENT = "a comment was added to the alert"
DEDUPLICATED = "alert was deduplicated"
GENERIC_ENRICH = "alert enriched"

# descriptions keep itself writes (the "recieved" typo is stored data)
TRIGGERED_DESCRIPTION = "Alert recieved from provider with status {status}"
DEDUP_DESCRIPTION_PREFIX = "Alert lastReceived enriched on deduplication"


def _migrations_dir() -> str:
    return str(Path(migrations_package.__file__).parent)


def _run_alembic(db_url: str, revision: str, downgrade: bool = False) -> None:
    """Upgrade/downgrade the temp database through alembic in a subprocess."""
    direction = "downgrade" if downgrade else "upgrade"
    script = (
        "from alembic import command\n"
        "from alembic.config import Config\n"
        f"config = Config()\n"
        f"config.set_main_option('script_location', {_migrations_dir()!r})\n"
        f"command.{direction}(config, {revision!r})\n"
    )
    env = dict(os.environ, DATABASE_CONNECTION_STRING=db_url, DB_ECHO="false")
    result = subprocess.run(
        [sys.executable, "-c", script], env=env, capture_output=True, text=True
    )
    if result.returncode != 0:
        raise AssertionError(
            f"alembic {direction} {revision} failed:\n{result.stdout}\n{result.stderr}"
        )


def _load_migration_module():
    """Load the migration file by path: its module name starts with a
    digit, so it cannot be imported the regular way."""
    path = Path(_migrations_dir()) / "versions" / MIGRATION_FILE_NAME
    spec = importlib.util.spec_from_file_location(
        "alert_audit_status_is_dedup_migration", path
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _legacy_rows():
    """(action, description, expected_status, expected_is_dedup) for the
    rows the pre-migration code wrote, including rows whose description
    does not parse and rows that must stay all-NULL."""
    return [
        # status-bearing actions with parsable descriptions
        (TRIGGERED, TRIGGERED_DESCRIPTION.format(status="firing"), "firing", None),
        (TRIGGERED, TRIGGERED_DESCRIPTION.format(status="resolved"), "resolved", None),
        (TRIGGERED, TRIGGERED_DESCRIPTION.format(status="pending"), "pending", None),
        (
            MANUAL_STATUS_CHANGE,
            "Alert status was changed to acknowledged by user@keephq",
            "acknowledged",
            None,
        ),
        (
            API_STATUS_CHANGE,
            "Alert status was changed to suppressed by API `my-key`",
            "suppressed",
            None,
        ),
        (AUTOMATIC_RESOLVE, "Alert automatically resolved", "resolved", None),
        (MANUAL_RESOLVE, "Alert manually resolved by user@keephq", "resolved", None),
        (
            API_AUTOMATIC_RESOLVE,
            "Alert automatically resolved by API `my-key`",
            "resolved",
            None,
        ),
        # status-bearing actions whose description does not yield a status
        (TRIGGERED, TRIGGERED_DESCRIPTION.format(status="flapping"), None, None),
        (TRIGGERED, "no status mentioned here", None, None),
        (TRIGGERED, "", None, None),
        (
            MANUAL_STATUS_CHANGE,
            "Alert status was changed to flapping by user@keephq",
            None,
            None,
        ),
        # non-status rows stay all-NULL
        (COMMENT, "a comment on the alert", None, None),
        (DEDUPLICATED, "Alert was deduplicated", None, None),
        # "alert enriched" rows split by the dedup description prefix
        (GENERIC_ENRICH, DEDUP_DESCRIPTION_PREFIX, None, True),
        (GENERIC_ENRICH, "Alert enriched by user@keephq - {'a': 1}", None, False),
        (GENERIC_ENRICH, "", None, False),
    ]


def _insert_legacy_rows(engine):
    """Insert the legacy rows (and a tenant row); returns the expected
    {description: (status, is_dedup)} mapping. status/is_dedup default to
    NULL, exactly as pre-migration rows look after the migration."""
    rows = _legacy_rows()
    with engine.begin() as conn:
        conn.execute(
            sa.text("INSERT INTO tenant (id, name) VALUES (:id, :name)"),
            {"id": TENANT_ID, "name": "migration-test"},
        )
        for action, description, _, _ in rows:
            conn.execute(
                sa.text(
                    "INSERT INTO alertaudit (id, fingerprint, tenant_id, timestamp, "
                    "user_id, action, description) "
                    "VALUES (:id, :fingerprint, :tenant_id, CURRENT_TIMESTAMP, "
                    ":user_id, :action, :description)"
                ),
                {
                    "id": uuid4().hex,
                    "fingerprint": "migration-test-fp",
                    "tenant_id": TENANT_ID,
                    "user_id": "system",
                    "action": action,
                    "description": description,
                },
            )
    return {
        (action, description): (status, is_dedup)
        for action, description, status, is_dedup in rows
    }


def _load_rows(engine):
    with engine.connect() as conn:
        return {
            (row["action"], row["description"]): (row["status"], row["is_dedup"])
            for row in conn.execute(
                sa.text("SELECT action, description, status, is_dedup FROM alertaudit")
            ).mappings()
        }


def _alertaudit_row_count(engine):
    with engine.connect() as conn:
        return conn.execute(sa.text("SELECT count(*) FROM alertaudit")).scalar()


def _alertaudit_columns(engine):
    return {c["name"] for c in sa.inspect(engine).get_columns("alertaudit")}


def test_migration_adds_columns_backfills_and_downgrades(tmp_path):
    db_url = f"sqlite:///{tmp_path / 'audit-migration.sqlite'}"

    # 1. build the schema up to the previous head
    _run_alembic(db_url, PREVIOUS_REVISION)
    engine = sa.create_engine(db_url)
    assert "status" not in _alertaudit_columns(engine)
    assert "is_dedup" not in _alertaudit_columns(engine)

    # 2. legacy rows, exactly as the pre-migration code wrote them
    expected = _insert_legacy_rows(engine)
    engine.dispose()

    # 3. upgrade to head: columns are added and backfilled
    _run_alembic(db_url, HEAD)

    # 4. every legacy row got the expected backfilled values
    engine = sa.create_engine(db_url)
    assert _load_rows(engine) == expected

    # 5. downgrade removes the columns and keeps the rows
    _run_alembic(db_url, PREVIOUS_REVISION, downgrade=True)
    assert "status" not in _alertaudit_columns(engine)
    assert "is_dedup" not in _alertaudit_columns(engine)
    assert _alertaudit_row_count(engine) == len(expected)
    engine.dispose()


def test_backfill_function_handles_batches_and_prefilled_rows(tmp_path):
    """_backfill() driven directly with a batch size of 2, over rows that
    include values written before the backfill (they must stay untouched)
    and NULL descriptions. Complements the alembic end-to-end test, which
    always runs with the production batch size."""
    db_url = f"sqlite:///{tmp_path / 'audit-backfill-function.sqlite'}"
    _run_alembic(db_url, HEAD)

    migration_module = _load_migration_module()
    import unittest.mock as mock

    with mock.patch.object(migration_module, "_BATCH_SIZE", 2):
        engine = sa.create_engine(db_url)
        expected = _insert_legacy_rows(engine)

        with engine.connect() as conn:
            # nothing was backfilled yet: the rows were written with NULLs
            assert all(
                status is None and is_dedup is None
                for status, is_dedup in _load_rows(engine).values()
            )
            migration_module._backfill(conn)
            conn.commit()

        assert _load_rows(engine) == expected

        # running it again changes nothing: backfilled rows no longer match
        with engine.connect() as conn:
            migration_module._backfill(conn)
            conn.commit()
        assert _load_rows(engine) == expected
        engine.dispose()
