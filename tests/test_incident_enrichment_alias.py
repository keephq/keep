from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from sqlalchemy.dialects import postgresql

from keep.api.core.db import create_incident_from_dict
from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.core.incidents import (
    INCIDENT_ENRICHMENT_ALIAS_NAME,
    __build_base_incident_query,
    __build_last_incidents_query,
    __build_last_incidents_total_count_query,
    get_last_incidents_by_cel,
)
from keep.api.models.db.alert import AlertEnrichment, Incident

POSTGRES_DIALECT = postgresql.dialect()


def _compile_postgresql(query) -> str:
    return str(
        query.compile(dialect=POSTGRES_DIALECT, compile_kwargs={"literal_binds": True})
    )


def _assert_incident_enrichment_join_uses_alias(sql: str) -> None:
    normalized = " ".join(sql.split())
    join_sql = (
        f"LEFT OUTER JOIN alertenrichment AS {INCIDENT_ENRICHMENT_ALIAS_NAME} ON "
    )
    assert join_sql in normalized
    on_clause = normalized.split(join_sql, 1)[1]
    on_clause = on_clause.split(" WHERE ", 1)[0].split(" ORDER BY ", 1)[0]
    assert f"{INCIDENT_ENRICHMENT_ALIAS_NAME}.tenant_id" in on_clause
    assert f"{INCIDENT_ENRICHMENT_ALIAS_NAME}.alert_fingerprint" in on_clause
    assert "alertenrichment.tenant_id" not in on_clause
    assert "alertenrichment.alert_fingerprint" not in on_clause


def test_incident_count_query_join_uses_enrichment_alias():
    query = __build_last_incidents_total_count_query(
        tenant_id=SINGLE_TENANT_UUID,
        is_candidate=True,
        is_predicted=True,
    )
    _assert_incident_enrichment_join_uses_alias(_compile_postgresql(query))


def test_incident_list_query_join_uses_enrichment_alias():
    query = __build_last_incidents_query(tenant_id=SINGLE_TENANT_UUID)
    sql = _compile_postgresql(query)
    _assert_incident_enrichment_join_uses_alias(sql)
    assert f"{INCIDENT_ENRICHMENT_ALIAS_NAME}.enrichments" in sql


def test_incident_facet_base_query_join_uses_enrichment_alias():
    built = __build_base_incident_query(
        tenant_id=SINGLE_TENANT_UUID,
        select_args=[Incident.id],
    )
    _assert_incident_enrichment_join_uses_alias(_compile_postgresql(built["query"]))


def test_incident_query_with_alert_cel_keeps_both_enrichment_joins():
    built = __build_base_incident_query(
        tenant_id=SINGLE_TENANT_UUID,
        cel='alert.fingerprint == "abc"',
        select_args=[Incident.id],
    )
    sql = " ".join(_compile_postgresql(built["query"]).split())
    _assert_incident_enrichment_join_uses_alias(sql)
    assert "LEFT OUTER JOIN alertenrichment ON" in sql


def test_concurrent_incident_query_compilation_keeps_enrichment_alias():
    def compile_count_query(_):
        query = __build_last_incidents_total_count_query(
            tenant_id=SINGLE_TENANT_UUID,
            is_candidate=True,
            is_predicted=True,
        )
        sql = _compile_postgresql(query)
        _assert_incident_enrichment_join_uses_alias(sql)
        return sql

    with ThreadPoolExecutor(max_workers=8) as executor:
        compiled = list(executor.map(compile_count_query, range(64)))

    assert len(compiled) == 64


def test_get_last_incidents_by_cel_loads_incident_enrichment(db_session):
    incident = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "enriched incident",
            "user_summary": "alias regression",
        },
        session=db_session,
    )
    fingerprint = (
        incident.id.hex
        if db_session.get_bind().dialect.name == "sqlite"
        else str(incident.id)
    )
    db_session.add(
        AlertEnrichment(
            tenant_id=SINGLE_TENANT_UUID,
            alert_fingerprint=fingerprint,
            enrichments={"status": "firing", "assignee": "oncall"},
        )
    )
    db_session.commit()

    with patch("keep.api.core.incidents.engine", db_session.get_bind()):
        incidents, count = get_last_incidents_by_cel(SINGLE_TENANT_UUID)

    assert count == 1
    assert len(incidents) == 1
    assert incidents[0].id == incident.id
    assert incidents[0].enrichments["assignee"] == "oncall"
