from datetime import UTC, datetime, timedelta, timezone
import importlib
from itertools import cycle
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import and_, desc, distinct, func

import keep.api.consts


from keep.api.models.db.incident import Incident
from keep.api.bl.incidents_bl import IncidentBl
from keep.api.bl.maintenance_windows_bl import MaintenanceWindowsBl
from keep.api.core.db import (
    IncidentSorting,
    add_alerts_to_incident,
    create_incident_from_dict,
    get_alert_by_event_id,
    get_alerts_data_for_incident,
    get_incident_alerts_by_incident_id,
    get_incident_by_id,
    get_incidents_count,
    get_last_incidents,
    merge_incidents_to_id,
    remove_alerts_to_incident_by_incident_id,
)
from keep.api.core.db_utils import get_json_extract_field
from keep.api.core.dependencies import SINGLE_TENANT_EMAIL, SINGLE_TENANT_UUID
from keep.api.models.alert import AlertDto, AlertSeverity, AlertStatus
from keep.api.models.db.alert import (
    NULL_FOR_DELETED_AT,
    Alert,
    Incident,
    LastAlertToIncident,
)
from keep.api.models.db.ai_suggestion import AISuggestion, AISuggestionType
from keep.api.models.db.incident import IncidentSeverity, IncidentStatus
from keep.api.models.db.mapping import MappingRule
from keep.api.models.db.rule import CreateIncidentOn, ResolveOn, Rule
from keep.api.models.db.tenant import Tenant
from keep.api.models.incident import IncidentDto, IncidentDtoIn
from keep.api.utils.enrichment_helpers import convert_db_alerts_to_dto_alerts
from keep.identitymanager.authenticatedentity import AuthenticatedEntity
from keep.identitymanager.rbac import Admin
from keep.rulesengine.rulesengine import RulesEngine
from tests.conftest import ElasticClientMock, PusherMock, WorkflowManagerMock
from tests.fixtures.client import client, test_app  # noqa


def test_get_alerts_data_for_incident(db_session, create_alert):
    for i in range(100):
        create_alert(
            f"alert-test-{i % 10}",
            AlertStatus.FIRING,
            datetime.utcnow(),
            {
                "source": [f"source_{i % 10}"],
                "service": f"service_{i % 10}",
            },
        )

    alerts = db_session.query(Alert).all()

    unique_fingerprints = db_session.query(
        func.count(distinct(Alert.fingerprint))
    ).scalar()

    assert 100 == db_session.query(func.count(Alert.id)).scalar()
    assert 10 == unique_fingerprints

    data = get_alerts_data_for_incident(
        SINGLE_TENANT_UUID, [a.fingerprint for a in alerts]
    )
    assert data["sources"] == set([f"source_{i}" for i in range(10)])
    assert data["services"] == set([f"service_{i}" for i in range(10)])


def test_add_remove_alert_to_incidents(db_session, setup_stress_alerts_no_elastic):
    alerts = setup_stress_alerts_no_elastic(100)
    # Adding 10 non-unique fingerprints
    alerts.extend(setup_stress_alerts_no_elastic(10))
    incident = create_incident_from_dict(
        SINGLE_TENANT_UUID, {"user_generated_name": "test", "user_summary": "test"}
    )

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 0
    assert total_incident_alerts == 0

    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident, [a.fingerprint for a in alerts]
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 100
    assert total_incident_alerts == 100
    # But 100 unique fingerprints
    assert incident.alerts_count == 100

    assert sorted(incident.affected_services) == sorted(
        ["service_{}".format(i) for i in range(10)]
    )
    assert sorted(incident.sources) == sorted(
        ["source_{}".format(i) for i in range(10)]
    )

    service_field = get_json_extract_field(db_session, Alert.event, "service")

    service_0 = (
        db_session.query(Alert.fingerprint).filter(service_field == "service_0").all()
    )

    # Testing unique fingerprints
    more_alerts_with_same_fingerprints = setup_stress_alerts_no_elastic(10)

    add_alerts_to_incident(
        SINGLE_TENANT_UUID,
        incident,
        [a.fingerprint for a in more_alerts_with_same_fingerprints],
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    assert incident.alerts_count == 100
    assert db_session.query(func.count(LastAlertToIncident.fingerprint)).scalar() == 100

    remove_alerts_to_incident_by_incident_id(
        SINGLE_TENANT_UUID,
        incident.id,
        [
            service_0[0].fingerprint,
        ],
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 99
    assert total_incident_alerts == 99

    assert "service_0" in incident.affected_services
    assert len(incident.affected_services) == 10
    assert sorted(incident.affected_services) == sorted(
        ["service_{}".format(i) for i in range(10)]
    )

    remove_alerts_to_incident_by_incident_id(
        SINGLE_TENANT_UUID, incident.id, [a.fingerprint for a in service_0]
    )

    # Removing shouldn't impact links between alert and incident if include_unlinked=True
    assert (
        len(
            get_incident_alerts_by_incident_id(
                incident_id=incident.id,
                tenant_id=incident.tenant_id,
                include_unlinked=True,
            )[0]
        )
        == 100
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 90
    assert total_incident_alerts == 90

    assert "service_0" not in incident.affected_services
    assert len(incident.affected_services) == 9
    assert sorted(incident.affected_services) == sorted(
        ["service_{}".format(i) for i in range(1, 10)]
    )

    source_1 = (
        db_session.query(Alert.fingerprint)
        .filter(Alert.provider_type == "source_1")
        .all()
    )

    remove_alerts_to_incident_by_incident_id(
        SINGLE_TENANT_UUID,
        incident.id,
        [
            source_1[0].fingerprint,
        ],
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 89
    assert total_incident_alerts == 89

    assert "source_1" in incident.sources
    # source_0 was removed together with service_1
    assert len(incident.sources) == 9
    assert sorted(incident.sources) == sorted(
        ["source_{}".format(i) for i in range(1, 10)]
    )

    remove_alerts_to_incident_by_incident_id(
        "keep", incident.id, [a.fingerprint for a in source_1]
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    assert len(incident.sources) == 8
    assert sorted(incident.sources) == sorted(
        ["source_{}".format(i) for i in range(2, 10)]
    )


def test_get_last_incidents(db_session, create_alert):

    severity_cycle = cycle([s.order for s in IncidentSeverity])
    status_cycle = cycle(
        [
            s.value
            for s in IncidentStatus
            if s not in [IncidentStatus.MERGED, IncidentStatus.DELETED]
        ]
    )
    services_cycle = cycle(["keep", None])

    for i in range(60):
        severity = next(severity_cycle)
        status = next(status_cycle)
        service = next(services_cycle)
        incident = create_incident_from_dict(
            SINGLE_TENANT_UUID,
            {
                "user_generated_name": f"test-{i}",
                "user_summary": f"test-{i}",
                "is_candidate": False,
                "severity": severity,
                "status": status,
            },
        )
        create_alert(
            f"alert-test-{i}",
            AlertStatus(status),
            datetime.utcnow(),
            {
                "severity": AlertSeverity.from_number(severity),
                "service": service,
            },
        )
        alert = db_session.query(Alert).order_by(Alert.timestamp.desc()).first()

        create_alert(
            f"alert-test-2-{i}",
            AlertStatus(status),
            datetime.utcnow(),
            {
                "severity": AlertSeverity.from_number(severity),
                "service": service,
            },
        )
        alert2 = db_session.query(Alert).order_by(Alert.timestamp.desc()).first()

        add_alerts_to_incident(
            SINGLE_TENANT_UUID, incident, [alert.fingerprint, alert2.fingerprint]
        )

    incidents_candidates, incidents_candidates_count = get_last_incidents(
        SINGLE_TENANT_UUID,
        is_candidate=True
    )
    assert len(incidents_candidates) == 0
    assert incidents_candidates_count == 0

    incidents, incidents_count = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False
    )
    assert len(incidents) == 25
    assert incidents_count == 60
    for i in range(25):
        assert incidents[i].user_generated_name == f"test-{i}"

    incidents_limit_5, incidents_count_limit_5 = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, limit=5
    )
    assert len(incidents_limit_5) == 5
    assert incidents_count_limit_5 == 60
    for i in range(5):
        assert incidents_limit_5[i].user_generated_name == f"test-{i}"

    incidents_limit_5_page_2, incidents_count_limit_5_page_2 = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, limit=5, offset=5
    )

    assert len(incidents_limit_5_page_2) == 5
    assert incidents_count_limit_5_page_2 == 60
    for i, j in enumerate(range(5, 10)):
        assert incidents_limit_5_page_2[i].user_generated_name == f"test-{j}"

    incidents_with_alerts, _ = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, with_alerts=True
    )
    for i in range(25):
        if incidents_with_alerts[i].status == IncidentStatus.MERGED.value:
            assert len(incidents_with_alerts[i]._alerts) == 0
        else:
            assert len(incidents_with_alerts[i]._alerts) == 2

    # Test sorting

    incidents_sorted_by_severity, _ = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, sorting=IncidentSorting.severity, limit=5
    )
    assert all(
        [i.severity == IncidentSeverity.LOW.order for i in incidents_sorted_by_severity]
    )

    # Test filters

    filters_1 = {"severity": [1]}
    incidents_with_filters_1, _ = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, filters=filters_1, limit=100
    )
    assert len(incidents_with_filters_1) == 12
    assert all([i.severity == 1 for i in incidents_with_filters_1])

    filters_2 = {"status": ["firing", "acknowledged"]}
    incidents_with_filters_2, _ = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, filters=filters_2, limit=100
    )
    assert (
        len(incidents_with_filters_2) == 20 + 20
    )  # 20 confirmed, 20 acknowledged because 60 incidents with cycled status
    assert all(
        [i.status in ["firing", "acknowledged"] for i in incidents_with_filters_2]
    )

    filters_3 = {"sources": ["keep"]}
    incidents_with_filters_3, _ = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, filters=filters_3, limit=100
    )
    assert len(incidents_with_filters_3) == 60
    assert all(["keep" in i.sources for i in incidents_with_filters_3])

    filters_4 = {"sources": ["grafana"]}
    incidents_with_filters_4, _ = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, filters=filters_4, limit=100
    )
    assert len(incidents_with_filters_4) == 0
    filters_5 = {"affected_services": "keep"}
    incidents_with_filters_5, _ = get_last_incidents(
        SINGLE_TENANT_UUID, is_candidate=False, filters=filters_5, limit=100
    )
    assert len(incidents_with_filters_5) == 30  # half of incidents
    assert all(["keep" in i.affected_services for i in incidents_with_filters_5])


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_incident_status_change(
    db_session, client, test_app, setup_stress_alerts_no_elastic
):

    alerts = setup_stress_alerts_no_elastic(100)
    incident = create_incident_from_dict(
        "keep", {"name": "test", "description": "test"}
    )

    add_alerts_to_incident(
        "keep", incident, [a.fingerprint for a in alerts], session=db_session
    )

    incident = get_incident_by_id(
        "keep", incident.id, with_alerts=True, session=db_session
    )

    alerts_dtos = convert_db_alerts_to_dto_alerts(incident._alerts, session=db_session)
    assert (
        len(
            [
                alert
                for alert in alerts_dtos
                if alert.status == AlertStatus.RESOLVED.value
            ]
        )
        == 0
    )

    response_ack = client.post(
        "/incidents/{}/status".format(incident.id),
        headers={"x-api-key": "some-key"},
        json={
            "status": IncidentStatus.ACKNOWLEDGED.value,
        },
    )

    assert response_ack.status_code == 200
    data = response_ack.json()
    assert data["id"] == str(incident.id)
    assert data["status"] == IncidentStatus.ACKNOWLEDGED.value

    db_session.expire_all()
    incident = get_incident_by_id(
        "keep", incident.id, with_alerts=True, session=db_session
    )

    assert incident.status == IncidentStatus.ACKNOWLEDGED.value
    alerts_dtos = convert_db_alerts_to_dto_alerts(incident._alerts)
    assert (
        len(
            [
                alert
                for alert in alerts_dtos
                if alert.status == AlertStatus.RESOLVED.value
            ]
        )
        == 0
    )

    response_resolved = client.post(
        "/incidents/{}/status".format(incident.id),
        headers={"x-api-key": "some-key"},
        json={
            "status": IncidentStatus.RESOLVED.value,
        },
    )

    assert response_resolved.status_code == 200
    data = response_resolved.json()
    assert data["id"] == str(incident.id)
    assert data["status"] == IncidentStatus.RESOLVED.value

    db_session.expire_all()
    incident = get_incident_by_id(
        "keep", incident.id, with_alerts=True, session=db_session
    )

    assert incident.status == IncidentStatus.RESOLVED.value
    # All alerts are resolved as well
    alerts_dtos = convert_db_alerts_to_dto_alerts(incident._alerts, session=db_session)
    assert (
        len(
            [
                alert
                for alert in alerts_dtos
                if alert.status == AlertStatus.RESOLVED.value
            ]
        )
        == 100
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_incident_status_change_manual_alert_enrichment(
    db_session, client, test_app, create_alert
):
    # Create an alert and add it to an incident
    create_alert(
        "alert-test",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    alert = db_session.query(Alert).filter_by(fingerprint="alert-test").first()
    incident = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Test Incident",
            "user_summary": "Test Incident Summary",
        },
    )
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident, [alert.fingerprint], session=db_session
    )

    # Ensure incident has one firing alert
    incident = get_incident_by_id(
        SINGLE_TENANT_UUID, incident.id, with_alerts=True, session=db_session
    )
    assert incident.status == IncidentStatus.FIRING.value
    assert len(incident._alerts) == 1
    assert incident._alerts[0].event["status"] == AlertStatus.FIRING.value

    with patch(
        "keep.identitymanager.identity_managers.noauth.noauth_authverifier.NoAuthVerifier._verify_api_key",
        return_value=AuthenticatedEntity(
            tenant_id=SINGLE_TENANT_UUID,
            email=SINGLE_TENANT_EMAIL,
            api_key_name=SINGLE_TENANT_UUID,
            role=Admin.get_name(),
        ),
    ):
        # Manually enrich the alert to change its status to resolved
        client.post(
            "/alerts/enrich?dispose_on_new_alert=true",
            headers={"x-api-key": "some-key"},
            json={
                "enrichments": {
                    "status": AlertStatus.RESOLVED.value,
                    "dismissed": False,
                    "dismissUntil": "",
                },
                "fingerprint": incident._alerts[0].fingerprint,
            },
        )

    # Refresh incident data and verify status change
    db_session.expire_all()
    incident = get_incident_by_id(
        SINGLE_TENANT_UUID, incident.id, with_alerts=True, session=db_session
    )
    assert len(incident._alerts) == 1

    alert_dtos = convert_db_alerts_to_dto_alerts(incident._alerts)

    assert alert_dtos[0].status == AlertStatus.RESOLVED.value
    assert incident.status == IncidentStatus.RESOLVED.value


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_incident_metadata(
    db_session, client, test_app, setup_stress_alerts_no_elastic
):
    severity_cycle = cycle([s.order for s in IncidentSeverity])
    status_cycle = cycle(
        [s.value for s in IncidentStatus if s != IncidentStatus.DELETED.value]
    )
    sources_cycle = cycle(["keep", "keep-test", "keep-test-2"])
    services_cycle = cycle(["keep", "keep-test", "keep-test-2"])

    for i in range(50):
        severity = next(severity_cycle)
        status = next(status_cycle)
        service = next(services_cycle)
        source = next(sources_cycle)
        create_incident_from_dict(
            SINGLE_TENANT_UUID,
            {
                "user_generated_name": f"test-{i}",
                "user_summary": f"test-{i}",
                "is_candidate": False,
                "assignee": f"assignee-{i % 5}",
                "severity": severity,
                "status": status,
                "sources": [source],
                "affected_services": [service],
            },
        )

    response = client.get(
        "/incidents/meta/",
        headers={"x-api-key": "some-key"},
    )

    assert response.status_code == 200

    data = response.json()
    assert len(data) == 5
    assert "statuses" in data
    assert data["statuses"] == [s.value for s in IncidentStatus]
    assert "severities" in data
    assert data["severities"] == [s.value for s in IncidentSeverity]
    assert "assignees" in data
    assert data["assignees"] == [f"assignee-{i}" for i in range(5)]
    assert "services" in data
    assert data["services"] == ["keep", "keep-test", "keep-test-2"]
    assert "sources" in data
    assert data["sources"] == ["keep", "keep-test", "keep-test-2"]


def test_add_alerts_with_same_fingerprint_to_incident(db_session, create_alert):
    create_alert(
        "fp1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    create_alert(
        "fp1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    create_alert(
        "fp2",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )

    db_alerts = db_session.query(Alert).all()

    fp1_alerts = [alert for alert in db_alerts if alert.fingerprint == "fp1"]
    fp2_alerts = [alert for alert in db_alerts if alert.fingerprint == "fp2"]

    assert len(db_alerts) == 3
    assert len(fp1_alerts) == 2
    assert len(fp2_alerts) == 1

    incident = create_incident_from_dict(
        SINGLE_TENANT_UUID, {"user_generated_name": "test", "user_summary": "test"}
    )

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 0
    assert total_incident_alerts == 0

    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident, [fp1_alerts[0].fingerprint]
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 1
    last_fp1_alert = (
        db_session.query(Alert.timestamp)
        .where(Alert.fingerprint == "fp1")
        .order_by(desc(Alert.timestamp))
        .first()
    )
    assert incident_alerts[0].timestamp == last_fp1_alert.timestamp
    assert total_incident_alerts == 1

    remove_alerts_to_incident_by_incident_id(
        SINGLE_TENANT_UUID, incident.id, [fp1_alerts[0].fingerprint]
    )

    incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    incident_alerts, total_incident_alerts = get_incident_alerts_by_incident_id(
        tenant_id=SINGLE_TENANT_UUID,
        incident_id=incident.id,
    )

    assert len(incident_alerts) == 0
    assert total_incident_alerts == 0


def test_merge_incidents(db_session, create_alert, setup_stress_alerts_no_elastic):
    incident_1 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Incident with info severity (destination)",
            "user_summary": "Incident with info severity (destination)",
        },
    )
    create_alert(
        "fp1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.INFO.value},
    )
    create_alert(
        "fp1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.INFO.value},
    )
    create_alert(
        "fp2",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.INFO.value},
    )
    alerts_1 = db_session.query(Alert).all()
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident_1, [a.fingerprint for a in alerts_1]
    )
    incident_2 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Incident with critical severity",
            "user_summary": "Incident with critical severity",
        },
    )
    create_alert(
        "fp20-0",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    create_alert(
        "fp20-1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    create_alert(
        "fp20-2",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    alerts_2 = (
        db_session.query(Alert).filter(Alert.fingerprint.startswith("fp20")).all()
    )
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident_2, [a.fingerprint for a in alerts_2]
    )
    incident_3 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Incident with warning severity",
            "user_summary": "Incident with warning severity",
        },
    )
    create_alert(
        "fp30-0",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.WARNING.value},
    )
    create_alert(
        "fp30-1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.INFO.value},
    )
    create_alert(
        "fp30-2",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.WARNING.value},
    )
    alerts_3 = (
        db_session.query(Alert).filter(Alert.fingerprint.startswith("fp30")).all()
    )
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident_3, [a.fingerprint for a in alerts_3]
    )

    # before merge
    incident_1 = get_incident_by_id(SINGLE_TENANT_UUID, incident_1.id)
    assert incident_1.severity == IncidentSeverity.INFO.order
    incident_2 = get_incident_by_id(SINGLE_TENANT_UUID, incident_2.id)
    assert incident_2.severity == IncidentSeverity.CRITICAL.order
    incident_3 = get_incident_by_id(SINGLE_TENANT_UUID, incident_3.id)
    assert incident_3.severity == IncidentSeverity.WARNING.order

    merge_incidents_to_id(
        SINGLE_TENANT_UUID,
        [incident_2.id, incident_3.id],
        incident_1.id,
        "test-user-email",
    )

    db_session.expire_all()

    incident_1 = get_incident_by_id(SINGLE_TENANT_UUID, incident_1.id, with_alerts=True)
    assert len(incident_1._alerts) == 8
    assert incident_1.severity == IncidentSeverity.CRITICAL.order

    incident_2 = get_incident_by_id(SINGLE_TENANT_UUID, incident_2.id, with_alerts=True)
    assert len(incident_2._alerts) == 0
    assert incident_2.status == IncidentStatus.MERGED.value
    assert incident_2.merged_into_incident_id == incident_1.id
    assert incident_2.merged_at is not None
    assert incident_2.merged_by == "test-user-email"

    incident_3 = get_incident_by_id(
        SINGLE_TENANT_UUID, incident_3.id, with_alerts=True, session=db_session
    )
    assert len(incident_3._alerts) == 0
    assert incident_3.status == IncidentStatus.MERGED.value
    assert incident_3.merged_into_incident_id == incident_1.id
    assert incident_3.merged_at is not None
    assert incident_3.merged_by == "test-user-email"


# The SQLite test database shares one connection between all sessions, so only
# a real database catches two sessions of one merge waiting on each other's row
# locks (https://github.com/keephq/keep/issues/6973).
@pytest.mark.parametrize("db_session", [None, {"db": "mysql"}], indirect=True)
def test_merge_several_incidents(db_session, create_alert):
    destination = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {"user_generated_name": "destination", "user_summary": "destination"},
    )
    sources = []
    for name in ("source-1", "source-2", "source-3"):
        incident = create_incident_from_dict(
            SINGLE_TENANT_UUID, {"user_generated_name": name, "user_summary": name}
        )
        create_alert(
            f"fp-{name}",
            AlertStatus.FIRING,
            datetime.utcnow(),
            {"severity": AlertSeverity.WARNING.value},
        )
        add_alerts_to_incident(SINGLE_TENANT_UUID, incident, [f"fp-{name}"])
        sources.append(incident)

    merged_ids, failed_ids = merge_incidents_to_id(
        SINGLE_TENANT_UUID,
        [source.id for source in sources],
        destination.id,
        "test-user-email",
    )

    assert set(merged_ids) == {source.id for source in sources}
    assert failed_ids == []

    destination = get_incident_by_id(
        SINGLE_TENANT_UUID, destination.id, with_alerts=True
    )
    assert {alert.fingerprint for alert in destination._alerts} == {
        "fp-source-1",
        "fp-source-2",
        "fp-source-3",
    }
    assert destination.alerts_count == 3

    for source in sources:
        source = get_incident_by_id(SINGLE_TENANT_UUID, source.id, with_alerts=True)
        assert source.status == IncidentStatus.MERGED.value
        assert source.merged_into_incident_id == destination.id
        assert source._alerts == []
        assert source.alerts_count == 0


"""
@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_merge_incidents_app(
    db_session, client, test_app, setup_stress_alerts_no_elastic, create_alert
):
    incident_1 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Incident with info severity (destination)",
            "user_summary": "Incident with info severity (destination)",
        },
    )
    for i in range(50):
        create_alert(
            f"alert-1-{i}",
            AlertStatus.FIRING,
            datetime.utcnow(),
            {"severity": AlertSeverity.INFO.value},
        )
    alerts_1 = (
        db_session.query(Alert).filter(Alert.fingerprint.startswith("alert-1-")).all()
    )
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident_1, [a.id for a in alerts_1]
    )
    incident_2 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Incident with critical severity",
            "user_summary": "Incident with critical severity",
        },
    )
    for i in range(50):
        create_alert(
            f"alert-2-{i}",
            AlertStatus.FIRING,
            datetime.utcnow(),
            {"severity": AlertSeverity.CRITICAL.value, "service": "second-service"},
        )
    alerts_2 = (
        db_session.query(Alert).filter(Alert.fingerprint.startswith("alert-2-")).all()
    )
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident_2, [a.id for a in alerts_2]
    )
    incident_3 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {"user_generated_name": "test-3", "user_summary": "test-3"},
    )
    alerts_3 = setup_stress_alerts_no_elastic(50)
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident_3, [a.id for a in alerts_3]
    )
    empty_incident = create_incident_from_dict(
        SINGLE_TENANT_UUID, {"user_generated_name": "test-4", "user_summary": "test-4"}
    )

    incident_1_before_via_api = client.get(
        f"/incidents/{incident_1.id}", headers={"x-api-key": "some-key"}
    ).json()
    assert incident_1_before_via_api["severity"] == IncidentSeverity.INFO.value
    assert incident_1_before_via_api["alerts_count"] == 50
    assert "second-service" not in incident_1_before_via_api["services"]

    response = client.post(
        "/incidents/merge",
        headers={"x-api-key": "some-key"},
        json={
            "source_incident_ids": [
                str(incident_2.id),
                str(incident_3.id),
                str(empty_incident.id),
            ],
            "destination_incident_id": str(incident_1.id),
        },
    )

    assert response.status_code == 200
    result = response.json()
    assert set(result["merged_incident_ids"]) == {
        str(incident_2.id),
        str(incident_3.id),
    }
    assert result["skipped_incident_ids"] == [str(empty_incident.id)]
    assert result["failed_incident_ids"] == []

    incident_1_via_api = client.get(
        f"/incidents/{incident_1.id}", headers={"x-api-key": "some-key"}
    ).json()

    assert incident_1_via_api["id"] == str(incident_1.id)
    assert incident_1_via_api["severity"] == IncidentSeverity.CRITICAL.value
    assert incident_1_via_api["alerts_count"] == 150
    assert "second-service" in incident_1_via_api["services"]

    incident_2_via_api = client.get(
        f"/incidents/{incident_2.id}", headers={"x-api-key": "some-key"}
    ).json()
    assert incident_2_via_api["status"] == IncidentStatus.MERGED.value
    assert incident_2_via_api["merged_into_incident_id"] == str(incident_1.id)

    incident_3_via_api = client.get(
        f"/incidents/{incident_3.id}",
        headers={"x-api-key": "some-key"},
    ).json()
    assert incident_3_via_api["status"] == IncidentStatus.MERGED.value
    assert incident_3_via_api["merged_into_incident_id"] == str(incident_1.id)
"""


@pytest.mark.asyncio
async def test_split_incident(db_session, create_alert):
    # Create source incident with multiple alerts
    incident_source = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Source incident with mixed severity",
            "user_summary": "Source incident with mixed severity",
        },
    )

    # Create alerts with different severities
    create_alert(
        "fp1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    create_alert(
        "fp2",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.WARNING.value},
    )
    create_alert(
        "fp3",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.INFO.value},
    )

    alerts = db_session.query(Alert).all()
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident_source, [a.fingerprint for a in alerts]
    )

    # Create destination incident
    incident_dest = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Destination incident",
            "user_summary": "Destination incident",
        },
    )

    # Verify initial state
    incident_source = get_incident_by_id(
        SINGLE_TENANT_UUID, incident_source.id, with_alerts=True
    )
    assert len(incident_source._alerts) == 3
    assert incident_source.severity == IncidentSeverity.CRITICAL.order

    incident_dest = get_incident_by_id(
        SINGLE_TENANT_UUID, incident_dest.id, with_alerts=True
    )
    assert len(incident_dest._alerts) == 0

    # Split the critical alert using IncidentBl
    critical_alert = next(
        a for a in alerts if a.event["severity"] == AlertSeverity.CRITICAL.value
    )
    incident_bl = IncidentBl(SINGLE_TENANT_UUID, db_session, pusher_client=None)

    # Move alert to destination incident
    await incident_bl.add_alerts_to_incident(
        incident_id=incident_dest.id, alert_fingerprints=[critical_alert.fingerprint]
    )

    # Remove alert from source incident
    incident_bl.delete_alerts_from_incident(
        incident_id=incident_source.id, alert_fingerprints=[critical_alert.fingerprint]
    )

    db_session.expire_all()

    # Verify final state
    incident_source = get_incident_by_id(
        SINGLE_TENANT_UUID, incident_source.id, with_alerts=True
    )
    assert len(incident_source._alerts) == 2
    assert incident_source.severity == IncidentSeverity.WARNING.order

    incident_dest = get_incident_by_id(
        SINGLE_TENANT_UUID, incident_dest.id, with_alerts=True
    )
    assert len(incident_dest._alerts) == 1
    assert incident_dest.severity == IncidentSeverity.CRITICAL.order
    assert incident_dest._alerts[0].fingerprint == critical_alert.fingerprint
    assert len(incident_dest._alerts) == 1
    assert incident_dest.severity == IncidentSeverity.CRITICAL.order
    assert incident_dest._alerts[0].fingerprint == critical_alert.fingerprint


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_split_incident_app(db_session, client, test_app, create_alert):
    create_alert(
        "fp1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.WARNING.value},
    )
    create_alert(
        "fp2",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.WARNING.value},
    )
    create_alert(
        "fp3",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )
    alerts = db_session.query(Alert).all()
    critical_alert = next(
        a for a in alerts if a.event["severity"] == AlertSeverity.CRITICAL.value
    )
    incident_1 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {"user_generated_name": "Source incident", "user_summary": "Source incident"},
    )
    add_alerts_to_incident(
        SINGLE_TENANT_UUID,
        incident_1,
        [a.fingerprint for a in alerts],
        session=db_session,
    )

    incident_1 = get_incident_by_id(
        SINGLE_TENANT_UUID, incident_1.id, with_alerts=True, session=db_session
    )
    assert len(incident_1._alerts) == 3

    incident_2 = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Destination incident",
            "user_summary": "Destination incident",
        },
    )
    incident_2 = get_incident_by_id(
        SINGLE_TENANT_UUID, incident_2.id, with_alerts=True, session=db_session
    )
    assert len(incident_2._alerts) == 0

    response = client.post(
        f"/incidents/{str(incident_1.id)}/split",
        headers={"x-api-key": "some-key"},
        json={
            "alert_fingerprints": [critical_alert.fingerprint],
            "destination_incident_id": str(incident_2.id),
        },
    )

    assert response.status_code == 200

    incident_1_after_via_api = client.get(
        f"/incidents/{incident_1.id}", headers={"x-api-key": "some-key"}
    ).json()
    assert incident_1_after_via_api["severity"] == IncidentSeverity.WARNING.value
    assert incident_1_after_via_api["alerts_count"] == 2

    incident_2_after_via_api = client.get(
        f"/incidents/{incident_2.id}", headers={"x-api-key": "some-key"}
    ).json()
    assert incident_2_after_via_api["severity"] == IncidentSeverity.CRITICAL.value
    assert incident_2_after_via_api["alerts_count"] == 1


def test_cross_tenant_exposure_issue_2768(db_session, create_alert):

    tenant_data = [
        Tenant(id="tenant_1", name="test-tenant-1", created_by="tests-1@keephq.dev"),
        Tenant(id="tenant_2", name="test-tenant-2", created_by="tests-2@keephq.dev"),
    ]
    db_session.add_all(tenant_data)
    db_session.commit()

    incident_tenant_1 = create_incident_from_dict(
        "tenant_1", {"user_generated_name": "test", "user_summary": "test"}
    )
    incident_tenant_2 = create_incident_from_dict(
        "tenant_2", {"user_generated_name": "test", "user_summary": "test"}
    )

    create_alert(
        "non-unique-fingerprint",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {},
        tenant_id="tenant_1",
    )

    create_alert(
        "non-unique-fingerprint",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {},
        tenant_id="tenant_2",
    )

    alert_tenant_1 = (
        db_session.query(Alert).filter(Alert.tenant_id == "tenant_1").first()
    )
    alert_tenant_2 = (
        db_session.query(Alert).filter(Alert.tenant_id == "tenant_2").first()
    )

    add_alerts_to_incident(
        "tenant_1", incident_tenant_1, [alert_tenant_1.fingerprint]
    )
    add_alerts_to_incident(
        "tenant_2", incident_tenant_2, [alert_tenant_2.fingerprint]
    )

    incident_tenant_1 = get_incident_by_id("tenant_1", incident_tenant_1.id)
    incident_tenant_1_alerts, total_incident_tenant_1_alerts = (
        get_incident_alerts_by_incident_id(
            tenant_id="tenant_1",
            incident_id=incident_tenant_1.id,
        )
    )
    assert incident_tenant_1.alerts_count == 1
    assert total_incident_tenant_1_alerts == 1
    assert len(incident_tenant_1_alerts) == 1

    incident_tenant_2 = get_incident_by_id("tenant_2", incident_tenant_2.id)
    incident_tenant_2_alerts, total_incident_tenant_2_alerts = (
        get_incident_alerts_by_incident_id(
            tenant_id="tenant_2",
            incident_id=incident_tenant_2.id,
        )
    )
    assert incident_tenant_2.alerts_count == 1
    assert total_incident_tenant_2_alerts == 1
    assert len(incident_tenant_2_alerts) == 1


def test_incident_bl_create_incident(db_session):

    pusher = PusherMock()
    workflow_manager = WorkflowManagerMock()

    with patch("keep.api.bl.incidents_bl.WorkflowManager", workflow_manager):
        incident_bl = IncidentBl(
            tenant_id=SINGLE_TENANT_UUID, session=db_session, pusher_client=pusher
        )

        incidents_count = db_session.query(Incident).count()
        assert incidents_count == 0

        incident_dto_in = IncidentDtoIn(
            **{
                "user_generated_name": "Incident name",
                "user_summary": "Keep: Incident description",
                "status": "firing",
            }
        )

        incident_dto = incident_bl.create_incident(
            incident_dto_in, generated_from_ai=False
        )
        assert isinstance(incident_dto, IncidentDto)

        incidents_count = db_session.query(Incident).count()
        assert incidents_count == 1

        assert incident_dto.is_candidate is False
        assert incident_dto.is_predicted is False

        incident = db_session.query(Incident).get(incident_dto.id)
        assert incident.user_generated_name == "Incident name"
        assert incident.status == "firing"
        assert incident.user_summary == "Keep: Incident description"
        assert incident.is_candidate is False
        assert incident.is_predicted is False

        # Check pusher

        assert len(pusher.triggers) == 1
        channel, event_name, data = pusher.triggers[0]
        assert channel == f"private-{SINGLE_TENANT_UUID}"
        assert event_name == "incident-change"
        assert isinstance(data, dict)
        assert "incident_id" in data
        assert (
            data["incident_id"] is None
        )  # For new incidents we don't send incident.id

        # Check workflow manager
        assert len(workflow_manager.events) == 1
        wf_tenant_id, wf_incident_dto, wf_action = workflow_manager.events[0]
        assert wf_tenant_id == SINGLE_TENANT_UUID
        assert wf_incident_dto.id == incident_dto.id
        assert wf_action == "created"

        incident_dto_ai = incident_bl.create_incident(
            incident_dto_in, generated_from_ai=True
        )
        assert isinstance(incident_dto_ai, IncidentDto)

        incidents_count = db_session.query(Incident).count()
        assert incidents_count == 2

        assert incident_dto_ai.is_candidate is False
        assert incident_dto_ai.is_predicted is False


def test_incident_bl_update_incident(db_session):
    pusher = PusherMock()
    workflow_manager = WorkflowManagerMock()

    with patch("keep.api.bl.incidents_bl.WorkflowManager", workflow_manager):
        incident_bl = IncidentBl(
            tenant_id=SINGLE_TENANT_UUID, session=db_session, pusher_client=pusher
        )
        incident_dto_in = IncidentDtoIn(
            **{
                "user_generated_name": "Incident name",
                "user_summary": "Keep: Incident description",
                "status": "firing",
            }
        )

        incident_dto = incident_bl.create_incident(incident_dto_in)

        incidents_count = db_session.query(Incident).count()
        assert incidents_count == 1

        new_incident_dto_in = IncidentDtoIn(
            **{
                "user_generated_name": "Not an incident",
                "user_summary": "Keep: Incident description",
                "status": "firing",
            }
        )

        incident_dto_update = incident_bl.update_incident(
            incident_dto.id, new_incident_dto_in, False
        )

        incidents_count = db_session.query(Incident).count()
        assert incidents_count == 1

        assert incident_dto_update.name == "Not an incident"

        incident = db_session.query(Incident).get(incident_dto.id)
        assert incident.user_generated_name == "Not an incident"
        assert incident.status == "firing"
        assert incident.user_summary == "Keep: Incident description"

        # Check error if no incident found
        with pytest.raises(HTTPException, match="Incident not found"):
            incident_bl.update_incident(uuid4(), incident_dto_update, False)

        # Check workflowmanager
        assert len(workflow_manager.events) == 2
        wf_tenant_id, wf_incident_dto, wf_action = workflow_manager.events[-1]
        assert wf_tenant_id == SINGLE_TENANT_UUID
        assert wf_incident_dto.id == incident_dto.id
        assert wf_action == "updated"

        # Check pusher
        assert len(pusher.triggers) == 2  # 1 for create, 1 for update
        channel, event_name, data = pusher.triggers[-1]
        assert channel == f"private-{SINGLE_TENANT_UUID}"
        assert event_name == "incident-change"
        assert isinstance(data, dict)
        assert "incident_id" in data
        assert data["incident_id"] == str(incident_dto.id)


def test_incident_bl_delete_incident(db_session):
    pusher = PusherMock()
    workflow_manager = WorkflowManagerMock()

    with patch("keep.api.bl.incidents_bl.WorkflowManager", workflow_manager):
        incident_bl = IncidentBl(
            tenant_id=SINGLE_TENANT_UUID, session=db_session, pusher_client=pusher
        )
        # Check error if no incident found
        with pytest.raises(HTTPException, match="Incident not found"):
            incident_bl.delete_incident(uuid4())

        incident_dto_in = IncidentDtoIn(
            **{
                "user_generated_name": "Incident name",
                "user_summary": "Keep: Incident description",
                "status": "firing",
            }
        )

        incident_dto = incident_bl.create_incident(incident_dto_in)

        incidents_count = (
            db_session.query(Incident)
            .filter(Incident.status != IncidentStatus.DELETED.value)
            .count()
        )
        assert incidents_count == 1

        incident_bl.delete_incident(incident_dto.id)

        incidents_count = (
            db_session.query(Incident)
            .filter(Incident.status != IncidentStatus.DELETED.value)
            .count()
        )
        assert incidents_count == 0

        # Check pusher
        assert len(pusher.triggers) == 2  # Created, deleted

        channel, event_name, data = pusher.triggers[-1]
        assert channel == f"private-{SINGLE_TENANT_UUID}"
        assert event_name == "incident-change"
        assert isinstance(data, dict)
        assert "incident_id" in data
        assert data["incident_id"] is None

        # Check workflow manager
        assert len(workflow_manager.events) == 2  # Created, deleted
        wf_tenant_id, wf_incident_dto, wf_action = workflow_manager.events[-1]
        assert wf_tenant_id == SINGLE_TENANT_UUID
        assert wf_incident_dto.id == incident_dto.id
        assert wf_action == "deleted"


@pytest.mark.asyncio
async def test_incident_bl_add_alert_to_incident(db_session, create_alert):
    pusher = PusherMock()
    workflow_manager = WorkflowManagerMock()
    elastic_client = ElasticClientMock()

    with patch("keep.api.bl.incidents_bl.WorkflowManager", workflow_manager):
        with patch("keep.api.bl.incidents_bl.ElasticClient", elastic_client):
            incident_bl = IncidentBl(
                tenant_id=SINGLE_TENANT_UUID, session=db_session, pusher_client=pusher
            )
            incident_dto_in = IncidentDtoIn(
                **{
                    "user_generated_name": "Incident name",
                    "user_summary": "Keep: Incident description",
                    "status": "firing",
                }
            )

            incident_dto = incident_bl.create_incident(incident_dto_in)

            incidents_count = db_session.query(Incident).count()
            assert incidents_count == 1

            with pytest.raises(HTTPException, match="Incident not found"):
                await incident_bl.add_alerts_to_incident(uuid4(), [], False)

            create_alert(
                "alert-test-1",
                AlertStatus("firing"),
                datetime.utcnow(),
                {},
            )

            await incident_bl.add_alerts_to_incident(
                incident_dto.id, ["alert-test-1"], False
            )

            alerts_to_incident_count = (
                db_session.query(LastAlertToIncident)
                .where(LastAlertToIncident.incident_id == incident_dto.id)
                .count()
            )
            assert alerts_to_incident_count == 1

            alert_to_incident = (
                db_session.query(LastAlertToIncident)
                .where(LastAlertToIncident.fingerprint == "alert-test-1")
                .first()
            )
            assert alert_to_incident is not None

            # Check pusher
            assert len(pusher.triggers) == 2  # Created, update

            channel, event_name, data = pusher.triggers[-1]
            assert channel == f"private-{SINGLE_TENANT_UUID}"
            assert event_name == "incident-change"
            assert isinstance(data, dict)
            assert "incident_id" in data
            assert data["incident_id"] == str(incident_dto.id)

            # Check workflow manager
            assert len(workflow_manager.events) == 2  # Created, update
            wf_tenant_id, wf_incident_dto, wf_action = workflow_manager.events[-1]
            assert wf_tenant_id == SINGLE_TENANT_UUID
            assert wf_incident_dto.id == incident_dto.id
            assert wf_action == "updated"

            # Check elastic
            assert len(elastic_client.alerts) == 1
            el_tenant_id, el_alerts = elastic_client.alerts[-1]
            assert len(el_alerts) == 1
            assert el_tenant_id == SINGLE_TENANT_UUID
            assert el_alerts[-1].fingerprint == "alert-test-1"
            assert el_alerts[-1].incident == str(incident_dto.id)


@pytest.mark.asyncio
async def test_incident_bl_delete_alerts_from_incident(db_session, create_alert):
    pusher = PusherMock()
    workflow_manager = WorkflowManagerMock()
    elastic_client = ElasticClientMock()

    with patch("keep.api.bl.incidents_bl.WorkflowManager", workflow_manager):
        with patch("keep.api.bl.incidents_bl.ElasticClient", elastic_client):
            incident_bl = IncidentBl(
                tenant_id=SINGLE_TENANT_UUID, session=db_session, pusher_client=pusher
            )
            incident_dto_in = IncidentDtoIn(
                **{
                    "user_generated_name": "Incident name",
                    "user_summary": "Keep: Incident description",
                    "status": "firing",
                }
            )

            incident_dto = incident_bl.create_incident(incident_dto_in)

            incidents_count = db_session.query(Incident).count()
            assert incidents_count == 1

            with pytest.raises(HTTPException, match="Incident not found"):
                incident_bl.delete_alerts_from_incident(uuid4(), [])

            create_alert(
                "alert-test-1",
                AlertStatus("firing"),
                datetime.utcnow(),
                {},
            )

            await incident_bl.add_alerts_to_incident(
                incident_dto.id, ["alert-test-1"], False
            )

            alerts_to_incident_count = (
                db_session.query(LastAlertToIncident)
                .where(
                    and_(
                        LastAlertToIncident.incident_id == incident_dto.id,
                        LastAlertToIncident.deleted_at == NULL_FOR_DELETED_AT,
                    )
                )
                .count()
            )
            assert alerts_to_incident_count == 1

            incident_bl.delete_alerts_from_incident(
                incident_dto.id,
                ["alert-test-1"],
            )

            alerts_to_incident_count = (
                db_session.query(LastAlertToIncident)
                .where(
                    and_(
                        LastAlertToIncident.incident_id == incident_dto.id,
                        LastAlertToIncident.deleted_at == NULL_FOR_DELETED_AT,
                    )
                )
                .count()
            )
            assert alerts_to_incident_count == 0

            # Check pusher
            # Created, updated (added event), updated(deleted event)
            assert len(pusher.triggers) == 3

            channel, event_name, data = pusher.triggers[-1]
            assert channel == f"private-{SINGLE_TENANT_UUID}"
            assert event_name == "incident-change"
            assert isinstance(data, dict)
            assert "incident_id" in data
            assert data["incident_id"] == str(incident_dto.id)

            # Check workflow manager
            # Created, updated (added event), updated(deleted event)
            assert len(workflow_manager.events) == 3
            wf_tenant_id, wf_incident_dto, wf_action = workflow_manager.events[-1]
            assert wf_tenant_id == SINGLE_TENANT_UUID
            assert wf_incident_dto.id == incident_dto.id
            assert wf_action == "updated"

            # Check elastic
            assert len(elastic_client.alerts) == 2
            el_tenant_id, el_alerts = elastic_client.alerts[-1]
            assert len(el_alerts) == 1
            assert el_tenant_id == SINGLE_TENANT_UUID
            assert el_alerts[-1].fingerprint == "alert-test-1"
            assert el_alerts[-1].incident is None


def test_correlation_with_mapping(db_session, create_alert):
    # 1. Create correlation rule for checkmk alerts
    correlation_rule = Rule(
        tenant_id=SINGLE_TENANT_UUID,
        name="CheckMK Alert Rule",
        definition={
            "sql": "N/A",  # Not used anymore
            "params": {},
        },
        definition_cel='source == "checkmk"',  # Match all CheckMK alerts
        timeframe=600,
        timeunit="seconds",
        created_by=SINGLE_TENANT_EMAIL,
        creation_time=datetime.utcnow(),
        require_approve=False,
        resolve_on=ResolveOn.ALL.value,
        create_on=CreateIncidentOn.ANY.value,
    )
    db_session.add(correlation_rule)

    # 2. Create mapping rule that adds host, location, owner based on service
    mapping_data = [
        {"service": "app1", "host": "host1", "location": "us-east", "owner": "team-a"},
        {"service": "app2", "host": "host2", "location": "us-west", "owner": "team-b"},
    ]

    mapping_rule = MappingRule(
        tenant_id=SINGLE_TENANT_UUID,
        name="Service Mapping",
        description="Map service to additional attributes",
        type="csv",
        matchers=[["service"]],
        rows=mapping_data,
        file_name="service_mapping.csv",
        priority=1,
        created_by=SINGLE_TENANT_EMAIL,
    )
    db_session.add(mapping_rule)
    db_session.commit()

    # Create RulesEngine instance
    RulesEngine(tenant_id=SINGLE_TENANT_UUID)

    # 3. Create alert that should trigger correlation rule
    create_alert(
        "checkmk-alert-1",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {
            "check_command": "check_disk_1",
            "source": ["checkmk"],
            "service": "app1",
            "severity": AlertSeverity.CRITICAL.value,
            "name": "CPU Usage High",
        },
    )

    # Verify incident was created
    incidents, total = get_last_incidents(
        tenant_id=SINGLE_TENANT_UUID, with_alerts=True, is_candidate=False
    )

    assert total == 1
    incident = incidents[0]

    # Verify incident has one alert
    assert incident.alerts_count == 1

    # Get first alert and verify mapping enrichment
    alert = incident._alerts[0]
    alert_db = get_alert_by_event_id(SINGLE_TENANT_UUID, str(alert.id))
    alert_dto = convert_db_alerts_to_dto_alerts([alert_db])[0]
    assert alert_dto.host == "host1"
    assert alert_dto.location == "us-east"
    assert alert_dto.owner == "team-a"

    # Create another alert for different service
    create_alert(
        "checkmk-alert-2",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {
            "check_command": "check_disk_2",
            "source": ["checkmk"],
            "service": "app2",
            "severity": AlertSeverity.CRITICAL.value,
            "name": "Memory Usage High",
        },
    )

    # Verify another incident was created
    incidents, total = get_last_incidents(
        tenant_id=SINGLE_TENANT_UUID, with_alerts=True, is_candidate=False
    )

    assert total == 1

    # Find the second incident (with app2 service)
    assert incidents[0].alerts_count == 2

    # Verify second incident's alert was properly mapped
    alert2 = incidents[0]._alerts[1]
    alert2_db = get_alert_by_event_id(SINGLE_TENANT_UUID, str(alert2.id))
    alert2_dto = convert_db_alerts_to_dto_alerts([alert2_db])[0]

    assert alert2_dto.host == "host2"
    assert alert2_dto.location == "us-west"
    assert alert2_dto.owner == "team-b"

    # Test non-matching service
    create_alert(
        "checkmk-alert-3",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {
            "check_command": "check_disk",
            "source": ["checkmk"],
            "service": "app3",  # Not in mapping
            "severity": AlertSeverity.CRITICAL.value,
            "name": "Disk Usage High",
        },
    )

    incidents, total = get_last_incidents(
        tenant_id=SINGLE_TENANT_UUID, with_alerts=True, is_candidate=False
    )

    assert total == 1
    assert incidents[0].alerts_count == 3


@pytest.mark.asyncio
async def test_incident_timestamps_based_on_alert_last_received(
    db_session, create_alert
):
    # Create alerts with past, current, and future timestamps

    now = datetime.now(UTC)
    past_date = now - timedelta(days=1)
    current_date = now
    future_date = now + timedelta(days=1)

    past_alert_data = {"lastReceived": past_date.isoformat()}
    current_alert_data = {"lastReceived": current_date.isoformat()}
    future_alert_data = {"lastReceived": future_date.isoformat()}

    create_alert(
        "past-alert",
        AlertStatus.FIRING,
        now,
        past_alert_data,
    )
    create_alert(
        "current-alert",
        AlertStatus.FIRING,
        now,
        current_alert_data,
    )
    create_alert(
        "future-alert",
        AlertStatus.FIRING,
        now,
        future_alert_data,
    )

    # Link alerts to an incident
    alerts = db_session.query(Alert).all()

    assert alerts[0].event["lastReceived"] == past_date.isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")
    assert alerts[1].event["lastReceived"] == current_date.isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")
    assert alerts[2].event["lastReceived"] == future_date.isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")

    incident = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Incident with varied timestamps",
            "user_summary": "Test incident",
        },
    )
    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident, [alert.fingerprint for alert in alerts]
    )

    # Refresh incident data
    db_session.expire_all()
    updated_incident = get_incident_by_id(SINGLE_TENANT_UUID, incident.id)

    # Assert that timestamps match expectations
    assert updated_incident.start_time.replace(microsecond=0) == past_date.replace(
        microsecond=0, tzinfo=None
    )
    assert updated_incident.last_seen_time.replace(
        microsecond=0
    ) == future_date.replace(microsecond=0, tzinfo=None)


@pytest.mark.asyncio
def test_incident_auto_resolve_without_rule( db_session, create_alert):

    incident = create_incident_from_dict(
        SINGLE_TENANT_UUID, {
            "user_generated_name": "test",
            "user_summary": "test",
            "resolve_on": ResolveOn.ALL.value,
        },
        session=db_session
    )

    create_alert(
        "alert-test",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )

    alerts = db_session.query(Alert).all()
    assert len(alerts) == 1

    add_alerts_to_incident(
        SINGLE_TENANT_UUID, incident, [alerts[0].fingerprint], session=db_session
    )

    db_session.refresh(incident)
    assert incident.status == IncidentStatus.FIRING.value

    create_alert(
        "alert-test",
        AlertStatus.RESOLVED,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )

    db_session.refresh(incident)
    assert incident.status == IncidentStatus.RESOLVED.value


@pytest.mark.asyncio
def test_incident_auto_resolve_only_if_active(db_session, create_alert):

    def create_incident_with_status(status: IncidentStatus):
        return create_incident_from_dict(
            SINGLE_TENANT_UUID, {
                "user_generated_name": "test",
                "user_summary": "test",
                "resolve_on": ResolveOn.ALL.value,
                "status": status.value
            },
            session=db_session
        )

    firing_incident = create_incident_with_status(IncidentStatus.FIRING)
    acknowledged_incident = create_incident_with_status(IncidentStatus.ACKNOWLEDGED)
    resolved_incident = create_incident_with_status(IncidentStatus.RESOLVED)
    deleted_incident = create_incident_with_status(IncidentStatus.DELETED)
    merged_incident = create_incident_with_status(IncidentStatus.MERGED)

    create_alert(
        "alert-test",
        AlertStatus.FIRING,
        datetime.utcnow(),
        {"severity": AlertSeverity.CRITICAL.value},
    )

    alerts = db_session.query(Alert).all()
    assert len(alerts) == 1

    for incident in [firing_incident, acknowledged_incident, resolved_incident, deleted_incident, merged_incident]:
        add_alerts_to_incident(
            SINGLE_TENANT_UUID, incident, [alerts[0].fingerprint], session=db_session
        )

    with patch("keep.api.tasks.process_event_task.IncidentBl.resolve_incident_if_require") as incident_bl_mock:
        create_alert(
            "alert-test",
            AlertStatus.RESOLVED,
            datetime.utcnow(),
            {"severity": AlertSeverity.CRITICAL.value},
        )
        assert incident_bl_mock.call_count == 2 # firing and acknowledged

def test_get_incidents_by_cel_is_visible_filter(db_session):
    """
    Tests that is_visible is correctly stored and queryable on Incident objects.
    """
    visible = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Visible Incident",
            "user_summary": "Test visible summary",
            "generated_summary": "Test visible summary gen",
            "is_visible": True,
        },
    )
    not_visible = create_incident_from_dict(
        SINGLE_TENANT_UUID,
        {
            "user_generated_name": "Not Visible Incident",
            "user_summary": "Test not visible summary",
            "generated_summary": "Test not visible summary gen",
            "is_visible": False,
        },
    )

    assert visible.is_visible is True
    assert not_visible.is_visible is False

    all_incidents = db_session.query(Incident).filter(
        Incident.tenant_id == SINGLE_TENANT_UUID,
    ).all()
    assert len(all_incidents) == 2

    visible_only = db_session.query(Incident).filter(
        Incident.tenant_id == SINGLE_TENANT_UUID,
        Incident.is_visible == True,
    ).all()
    assert len(visible_only) == 1
    assert visible_only[0].user_generated_name == "Visible Incident"

    not_visible_only = db_session.query(Incident).filter(
        Incident.tenant_id == SINGLE_TENANT_UUID,
        Incident.is_visible == False,
    ).all()
    assert len(not_visible_only) == 1
    assert not_visible_only[0].user_generated_name == "Not Visible Incident"

def test_incident_not_created_maintenance(
    db_session,
    create_alert,
    create_window_maintenance_active,
    finalize_window_maintenance,
    monkeypatch,
):
    """
    Feature: Creation incident
    Scenario: The Firing alert came in a Maintenance Window swaping its state to Maintenance.
              In the same window, came in the Resolved one.
              Once the Maintenance Window is over, the Maintenance alert is swapping again to
              recover its previous status (Firing) but as there was a Resolved matching
              with Firing by fingerprints, the incident shouldn't be created.
    """
    # GIVEN The strategy is block_alert_by_maintenance_window
    monkeypatch.setenv("MAINTENANCE_WINDOW_STRATEGY", "recover_previous_status")
    importlib.reload(keep.api.consts)
    importlib.reload(keep.api.bl.maintenance_windows_bl)
    #AND A rule matching by Source
    correlation_rule = Rule(
        tenant_id=SINGLE_TENANT_UUID,
        name="Rule-test",
        definition={
            "sql": "((source = :source_1))",
            "params": {"source_1": "test-source"},
        },
        definition_cel='source == "test-source"',
        timeframe=600,
        timeunit="seconds",
        created_by=SINGLE_TENANT_EMAIL,
        creation_time=(datetime.now(UTC) - timedelta(hours=3)).isoformat(),
        require_approve=False,
        resolve_on=ResolveOn.ALL.value,
        create_on=CreateIncidentOn.ANY.value,
    )
    db_session.add(correlation_rule)
    db_session.commit()
    db_session.refresh(correlation_rule)
    #AND A Maintenance Window matching by Source
    maintenance_w = create_window_maintenance_active(
        start=datetime.now(UTC) - timedelta(hours=3),
        end=datetime.now(UTC) + timedelta(hours=1),
        cel='source == "test-source"'
    )
    #AND An alert come in from Maintenance Window with Firing
    create_alert(
        "test-fingerprint",
        AlertStatus.FIRING,
        datetime.now(UTC) - timedelta(hours=1),
        {"severity": AlertSeverity.INFO.value,
        "lastReceived": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        "source": ["test-source"]},
        tenant_id=SINGLE_TENANT_UUID,
    )
    #AND An alert received in the same Maintenance Window with Resolved
    create_alert(
        "test-fingerprint",
        AlertStatus.RESOLVED,
        datetime.now(UTC) - timedelta(hours=1),
        {"severity": AlertSeverity.INFO.value,
        "lastReceived": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        "source": ["test-source"]},
        tenant_id=SINGLE_TENANT_UUID,
    )
    #AND an expired window
    finalize_window_maintenance(maintenance_w.id)
    #WHEN The recover strategy is checked
    MaintenanceWindowsBl.recover_strategy(logger=MagicMock(), session=db_session)
    #THEN its creation is refuse because of the Firing has been already closed by the Resolved.
    _, total = get_last_incidents(
        tenant_id=SINGLE_TENANT_UUID, with_alerts=True, is_candidate=False
    )
    assert total == 0


def test_create_incident_after_maintenance_window(
    db_session,
    create_alert,
    create_window_maintenance_active,
    finalize_window_maintenance,
    monkeypatch,
):
    """
    Feature: Creation incident when the maintenance window is over
    Scenario: The firing alert comes in directly to a Maintenance
                Window, once this is expired, the alert will continue
                the natural flow and it should create the incident.
    """
    # GIVEN The source not allowed to create incidents
    monkeypatch.setenv("MAINTENANCE_WINDOW_STRATEGY", "recover_previous_status")
    importlib.reload(keep.api.consts)
    importlib.reload(keep.api.bl.maintenance_windows_bl)
    # AND A Maintenance Window matching by Source
    maintenance_w = create_window_maintenance_active(
        start=datetime.now(UTC) - timedelta(hours=3),
        end=datetime.now(UTC) + timedelta(hours=1),
        cel='source == "test-source"'
    )
    # AND A rule matching by Source
    correlation_rule = Rule(
        tenant_id=SINGLE_TENANT_UUID,
        name="Rule-test-after-mw",
        definition={
            "sql": "((source = :source_1))",
            "params": {"source_1": "test-source"},
        },
        definition_cel='source == "test-source"',
        timeframe=600,
        timeunit="seconds",
        created_by=SINGLE_TENANT_EMAIL,
        creation_time=(datetime.now(UTC) - timedelta(hours=3)).isoformat(),
        require_approve=False,
        resolve_on=ResolveOn.ALL.value,
        create_on=CreateIncidentOn.ANY.value,
    )
    db_session.add(correlation_rule)
    db_session.commit()
    db_session.refresh(correlation_rule)
    # AND An alert come in
    create_alert(
        "test-fingerprint",
        AlertStatus.FIRING,
        datetime.now(UTC) - timedelta(hours=1),
        {
            "severity": AlertSeverity.INFO.value,
            "lastReceived": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
            "source": ["test-source"]
        },
        tenant_id=SINGLE_TENANT_UUID,
    )
    # WHEN The maintenance window is over
    finalize_window_maintenance(maintenance_w.id)
    # AND The recover strategy is checked
    MaintenanceWindowsBl.recover_strategy(logger=MagicMock(), session=db_session)

    # THEN The incident is created
    incidents, total = get_last_incidents(
        tenant_id=SINGLE_TENANT_UUID, with_alerts=True, is_candidate=False
    )
    assert total == 1
    assert incidents[total-1].user_generated_name == "Rule-test-after-mw"


def test_incident_dto_is_visible_from_db(db_session, create_alert):
    """Test that is_visible is correctly mapped in IncidentDto.from_db_incident()."""
    from keep.api.models.db.incident import Incident as DbIncident
    from keep.api.models.incident import IncidentDto
    from keep.api.models.db.incident import IncidentSeverity, IncidentStatus
    import datetime

    # Create a DB incident with is_visible=False
    db_incident = DbIncident(
        id=uuid4(),
        tenant_id=SINGLE_TENANT_UUID,
        user_generated_name="Test invisible incident",
        severity=IncidentSeverity.INFO.order,
        status=IncidentStatus.FIRING.value,
        is_visible=False,
        is_predicted=False,
        is_candidate=False,
        alerts_count=0,
        creation_time=datetime.datetime.utcnow(),
        start_time=datetime.datetime.utcnow(),
        last_seen_time=datetime.datetime.utcnow(),
    )
    db_session.add(db_incident)
    db_session.commit()

    # Convert to DTO
    dto = IncidentDto.from_db_incident(db_incident)
    assert dto.is_visible is False, "is_visible should be False when DB has is_visible=False"

    # Also test the default (True)
    db_incident2 = DbIncident(
        id=uuid4(),
        tenant_id=SINGLE_TENANT_UUID,
        user_generated_name="Test visible incident",
        severity=IncidentSeverity.INFO.order,
        status=IncidentStatus.FIRING.value,
        is_visible=True,
        is_predicted=False,
        is_candidate=False,
        alerts_count=0,
        creation_time=datetime.datetime.utcnow(),
        start_time=datetime.datetime.utcnow(),
        last_seen_time=datetime.datetime.utcnow(),
    )
    db_session.add(db_incident2)
    db_session.commit()

    dto2 = IncidentDto.from_db_incident(db_incident2)
    assert dto2.is_visible is True, "is_visible should be True when DB has is_visible=True"


def test_incident_dto_is_visible_to_db():
    """Test that is_visible is correctly mapped in IncidentDto.to_db_incident()."""
    from keep.api.models.incident import IncidentDto
    from keep.api.models.db.incident import IncidentSeverity, IncidentStatus
    import datetime

    dto = IncidentDto(
        id=uuid4(),
        user_generated_name="Test",
        severity=IncidentSeverity.INFO,
        status=IncidentStatus.FIRING.value,
        is_predicted=False,
        is_candidate=False,
        is_visible=False,
        alerts_count=0,
        alert_sources=[],
        services=[],
        creation_time=datetime.datetime.utcnow(),
        start_time=datetime.datetime.utcnow(),
        last_seen_time=datetime.datetime.utcnow(),
    )

    db_incident = dto.to_db_incident()
    assert db_incident.is_visible is False, "to_db_incident should preserve is_visible=False"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
@pytest.mark.parametrize(
    "echoed_keys",
    [
        {},
        {"alerts": None},
        {"alerts": []},
        {
            "alerts": [{"fingerprint": "alert-1"}],
            "name": "Suggested name",
            "description": "Suggested summary",
        },
    ],
    ids=["schema only", "null alerts", "no alerts", "echoed suggestion"],
)
def test_commit_ai_incident_without_echoed_keys(
    db_session, client, test_app, create_alert, monkeypatch, echoed_keys
):
    """`alerts` and `name` are not in the IncidentDto schema, so they are optional."""
    monkeypatch.setenv("OPENAI_API_KEY", "test")
    create_alert("alert-1", AlertStatus.FIRING, datetime.utcnow(), {})
    suggestion = AISuggestion(
        tenant_id=SINGLE_TENANT_UUID,
        user_id="test",
        suggestion_input={},
        suggestion_input_hash="hash",
        suggestion_type=AISuggestionType.INCIDENT_SUGGESTION,
        suggestion_content={},
        model="test",
    )
    db_session.add(suggestion)
    db_session.commit()

    def commit(accepted):
        return {
            "accepted": accepted,
            "original_suggestion": {},
            "changes": {},
            "incident": {
                "id": str(uuid4()),
                "user_generated_name": "DB outage",
                "user_summary": "test",
                "severity": "critical",
                "status": "firing",
                "alerts_count": 1,
                "alert_sources": [],
                "services": [],
                "is_predicted": False,
                "is_candidate": True,
                **echoed_keys,
            },
        }

    response = client.post(
        f"/incidents/ai/{suggestion.id}/commit",
        headers={"x-api-key": "some-key"},
        json=[commit(True), commit(False)],
    )

    assert response.status_code == 202, response.text
    (created,) = response.json()
    assert created["user_generated_name"] == "DB outage"
    incidents, total = get_last_incidents(SINGLE_TENANT_UUID, with_alerts=True)
    assert total == 1
    assert len(incidents[0].alerts) == len(echoed_keys.get("alerts") or [])
    assert incidents[0].generated_summary == echoed_keys.get("description")
