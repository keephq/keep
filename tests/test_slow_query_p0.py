import datetime
from pathlib import Path

import pytest
from sqlalchemy.dialects import sqlite

from keep.api.core.alerts import build_total_alerts_query, query_last_alerts
from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.core.workflows import (
    build_workflows_total_count_query,
    get_workflows_with_last_executions_v2,
)
from keep.api.models.db.alert import Alert, AlertEnrichment, LastAlert
from keep.api.models.db.workflow import WorkflowExecutionLog
from keep.api.models.query import QueryDto


def _compile_sql(query, dialect=None):
    dialect = dialect or sqlite.dialect()
    return str(query.compile(dialect=dialect))


def _seed_last_alert(db_session, fingerprint, timestamp, provider_type="prometheus"):
    alert = Alert(
        tenant_id=SINGLE_TENANT_UUID,
        provider_type=provider_type,
        provider_id=provider_type,
        event={"status": "firing", "severity": "critical"},
        fingerprint=fingerprint,
        timestamp=timestamp,
    )
    db_session.add(alert)
    db_session.commit()
    db_session.add(
        LastAlert(
            tenant_id=SINGLE_TENANT_UUID,
            fingerprint=fingerprint,
            alert_id=alert.id,
            timestamp=timestamp,
            first_timestamp=timestamp,
        )
    )
    db_session.commit()
    return alert


# ---------------------------------------------------------------------------
# workflowexecutionlog index
# ---------------------------------------------------------------------------


def test_workflow_execution_log_index_is_declared():
    index_names = {idx.name for idx in WorkflowExecutionLog.__table__.indexes}
    assert "idx_workflowexecutionlog_execution_timestamp" in index_names


def test_workflow_execution_log_migration_serializes_and_scopes_index_check():
    migrations_dir = (
        Path(__file__).resolve().parents[1] / "keep/api/models/db/migrations"
    )
    migration = (
        migrations_dir / "versions/2026-12-21-10-00_c3f9a2d7e1b4.py"
    ).read_text()
    sql = (
        migrations_dir / "sql/2026-12-21-10-00_c3f9a2d7e1b4.sql"
    ).read_text()
    env = (migrations_dir / "env.py").read_text()

    for source in (migration, sql, env):
        assert "pg_try_advisory_lock" in source
        assert "SELECT pg_advisory_lock" not in source
    assert "to_regclass" in migration and "indrelid" in migration
    assert "to_regclass" in sql and "indrelid" in sql
    assert sql.index("pg_try_advisory_lock") < sql.index("pg_advisory_unlock")
    assert sql.index("UPDATE alembic_version") < sql.index(
        "pg_advisory_unlock"
    )
    assert "time.monotonic" in env and "time.sleep" in env
    assert "TimeoutError" in env


# ---------------------------------------------------------------------------
# alerts count: only join tables referenced by the CEL filter
# ---------------------------------------------------------------------------


def test_alert_count_without_cel_does_not_join_alert_tables():
    query = build_total_alerts_query(
        SINGLE_TENANT_UUID, QueryDto(cel=None, limit=1000)
    )
    sql = _compile_sql(query)
    assert "JOIN alert " not in sql
    assert "JOIN alertenrichment" not in sql


def test_alert_count_last_alert_cel_does_not_join_alert_tables():
    query = build_total_alerts_query(
        SINGLE_TENANT_UUID,
        QueryDto(cel='timestamp >= "2026-01-01T00:00:00Z"', limit=1000),
    )
    sql = _compile_sql(query)
    assert "JOIN alert " not in sql
    assert "JOIN alertenrichment" not in sql


def test_alert_count_alert_field_cel_joins_only_alert():
    query = build_total_alerts_query(
        SINGLE_TENANT_UUID,
        QueryDto(cel='source == "prometheus"', limit=1000),
    )
    sql = _compile_sql(query)
    assert "JOIN alert " in sql
    assert "JOIN alertenrichment" not in sql


def test_alert_count_enrichment_field_cel_joins_alert_enrichment():
    query = build_total_alerts_query(
        SINGLE_TENANT_UUID,
        QueryDto(cel='severity == "critical"', limit=1000),
    )
    sql = _compile_sql(query)
    assert "JOIN alert " in sql
    assert "JOIN alertenrichment" in sql


def test_alert_count_enrichment_only_field_cel_joins_only_alert_enrichment():
    query = build_total_alerts_query(
        SINGLE_TENANT_UUID,
        QueryDto(cel="dismissed == true", limit=1000),
    )
    sql = _compile_sql(query)
    assert "JOIN alertenrichment" in sql
    assert "JOIN alert " not in sql


def test_alert_count_incident_cel_uses_distinct_count():
    query = build_total_alerts_query(
        SINGLE_TENANT_UUID,
        QueryDto(cel='incident.name == "Incident A"', limit=1000),
    )
    sql = _compile_sql(query)
    assert "count(distinct(lastalert.alert_id))" in sql.lower()
    assert "JOIN lastalerttoincident" in sql
    assert "JOIN incident" in sql


def test_alert_count_results_match_after_conditional_joins(db_session):
    now = datetime.datetime.utcnow()
    _seed_last_alert(db_session, "fp-1", now, "prometheus")
    _seed_last_alert(db_session, "fp-2", now, "grafana")

    assert db_session.exec(
        build_total_alerts_query(SINGLE_TENANT_UUID, QueryDto(cel=None))
    ).one()[0] == 2
    assert db_session.exec(
        build_total_alerts_query(
            SINGLE_TENANT_UUID, QueryDto(cel='source == "prometheus"')
        )
    ).one()[0] == 1
    assert db_session.exec(
        build_total_alerts_query(
            SINGLE_TENANT_UUID, QueryDto(cel='severity == "critical"')
        )
    ).one()[0] == 2

    alerts, total = query_last_alerts(
        SINGLE_TENANT_UUID, QueryDto(cel=None, limit=10, offset=0)
    )
    assert total == 2
    assert len(alerts) == 2


def test_alert_count_dismissed_filter_matches(db_session):
    now = datetime.datetime.utcnow()
    _seed_last_alert(db_session, "fp-dismissed", now)
    _seed_last_alert(db_session, "fp-active", now)
    db_session.add(
        AlertEnrichment(
            tenant_id=SINGLE_TENANT_UUID,
            alert_fingerprint="fp-dismissed",
            enrichments={"dismissed": True},
        )
    )
    db_session.add(
        AlertEnrichment(
            tenant_id=SINGLE_TENANT_UUID,
            alert_fingerprint="fp-active",
            enrichments={"dismissed": False},
        )
    )
    db_session.commit()

    assert db_session.exec(
        build_total_alerts_query(
            SINGLE_TENANT_UUID, QueryDto(cel="dismissed == true")
        )
    ).one()[0] == 1
    assert db_session.exec(
        build_total_alerts_query(
            SINGLE_TENANT_UUID, QueryDto(cel="dismissed == false")
        )
    ).one()[0] == 1


# ---------------------------------------------------------------------------
# workflow total count: skip latest-executions CTE unless CEL needs it
# ---------------------------------------------------------------------------


def test_workflow_count_without_cel_skips_execution_cte():
    query = build_workflows_total_count_query(SINGLE_TENANT_UUID, "")
    sql = _compile_sql(query)
    assert "latest_executions_subquery" not in sql
    assert "row_number" not in sql
    assert "DISTINCT" not in sql.upper()


def test_workflow_count_workflow_field_cel_skips_execution_cte():
    query = build_workflows_total_count_query(
        SINGLE_TENANT_UUID, 'name == "test-id-1"'
    )
    sql = _compile_sql(query)
    assert "latest_executions_subquery" not in sql
    assert "row_number" not in sql


@pytest.mark.parametrize(
    "cel",
    [
        'last_execution_status == "success"',
        'last_execution_time >= "2026-01-01T00:00:00Z"',
        'started >= "2026-01-01T00:00:00Z"',
    ],
)
def test_workflow_count_execution_field_cel_keeps_execution_cte(cel):
    query = build_workflows_total_count_query(SINGLE_TENANT_UUID, cel)
    sql = _compile_sql(query)
    assert "latest_executions_subquery" in sql
    assert "row_number" in sql


def test_workflow_count_results_match_for_both_paths(db_session):
    assert db_session.exec(
        build_workflows_total_count_query(SINGLE_TENANT_UUID, "")
    ).one()[0] == 2
    assert db_session.exec(
        build_workflows_total_count_query(
            SINGLE_TENANT_UUID, 'name == "test-id-1"'
        )
    ).one()[0] == 1
    assert db_session.exec(
        build_workflows_total_count_query(
            SINGLE_TENANT_UUID, 'last_execution_status == "success"'
        )
    ).one()[0] == 1


def test_workflow_list_still_returns_latest_execution(db_session):
    workflows, count = get_workflows_with_last_executions_v2(
        tenant_id=SINGLE_TENANT_UUID,
        cel="",
        limit=20,
        offset=0,
        sort_by="started",
        sort_dir="desc",
    )
    assert count == 2
    by_id = {item["workflow"].id: item for item in workflows}
    assert by_id["test-id-1"]["workflow_last_run_status"] == "success"
    assert by_id["test-id-1"]["workflow_last_executions"]
