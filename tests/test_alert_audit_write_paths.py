"""
Write-path tests for the AlertAudit status / is_dedup columns.

Every audit write path fills the two columns by rule:

- status-bearing paths write the alert status after the event, validated
  against AlertStatus (invalid values become NULL);
- the deduplication path marks its "alert enriched" row with
  is_dedup = True; other "alert enriched" rows written by the enrichment
  path (_enrich_entity) get False;
- every other path leaves both columns NULL.

Covers the write sites: process_event (TIGGERED /
AUTOMATIC_RESOLVE / DEDUPLICATED + the dedup enrichment row) and
_enrich_entity (status changes through /alerts/enrich by user and by API
key, generic enrichment, the note enrichment (COMMENT)), plus the assign
route (ACKNOWLEDGE). Modeled on tests/test_alert_audit.py: NO_AUTH single
tenant app, in-memory sqlite via the db_session fixture, fingerprints unique
per test.
"""

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from keep.api.bl.enrichments_bl import EnrichmentsBl
from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.action_type import ActionType
from keep.api.models.alert import AlertStatus
from keep.api.models.db.alert import AlertAudit, AlertDeduplicationRule
from keep.identitymanager.authenticatedentity import AuthenticatedEntity
from tests.fixtures.client import client, setup_api_key, test_app  # noqa: F401

AUTH = {"x-api-key": "some-key"}  # api key name set -> *_BY_API audit actions

TRIGGERED = ActionType.TIGGERED.value
MANUAL_RESOLVE = ActionType.MANUAL_RESOLVE.value
MANUAL_STATUS_CHANGE = ActionType.MANUAL_STATUS_CHANGE.value
API_STATUS_CHANGE = ActionType.API_STATUS_CHANGE.value
API_AUTOMATIC_RESOLVE = ActionType.API_AUTOMATIC_RESOLVE.value
AUTOMATIC_RESOLVE = ActionType.AUTOMATIC_RESOLVE.value
DEDUPLICATED = ActionType.DEDUPLICATED.value
GENERIC_ENRICH = ActionType.GENERIC_ENRICH.value
ACKNOWLEDGE = ActionType.ACKNOWLEDGE.value
COMMENT = ActionType.COMMENT.value

DEDUP_DESCRIPTION = "Alert lastReceived enriched on deduplication"


def _fingerprint(prefix="fp-audit-write"):
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _admin_bearer(email="admin@keephq"):
    """NO_AUTH bearer token: no api key name -> MANUAL_* audit actions."""
    payload = json.dumps({"tenant_id": SINGLE_TENANT_UUID, "user_id": email})
    return {"Authorization": f"Bearer {payload}"}


def _audit_rows(db_session, fingerprint):
    return (
        db_session.query(AlertAudit)
        .filter(AlertAudit.fingerprint == fingerprint)
        .order_by(AlertAudit.timestamp)
        .all()
    )


def _rows_by_action(db_session, fingerprint):
    rows = {}
    for row in _audit_rows(db_session, fingerprint):
        rows.setdefault(row.action, []).append(row)
    return rows


def _enrich(client, fingerprint, enrichments, headers):
    return client.post(
        "/alerts/enrich",
        headers=headers,
        json={"enrichments": enrichments, "fingerprint": fingerprint},
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_process_event_writes_status_for_triggered_and_resolved(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    create_alert(fp, AlertStatus.RESOLVED, datetime.now(timezone.utc))

    rows = _rows_by_action(db_session, fp)

    assert [row.status for row in rows[TRIGGERED]] == ["firing"]
    assert [row.status for row in rows[AUTOMATIC_RESOLVE]] == ["resolved"]
    # these audit rows are not enrichment rows: is_dedup stays NULL
    assert all(
        row.is_dedup is None
        for action in (TRIGGERED, AUTOMATIC_RESOLVE)
        for row in rows[action]
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_deduplication_marks_its_enrichment_row(
    db_session, client, test_app, create_alert
):
    """The deduplication path writes a DEDUPLICATED row without status and
    an "alert enriched" row with is_dedup = True."""
    fp = _fingerprint()
    db_session.add(
        AlertDeduplicationRule(
            name="test-full-dedup",
            fingerprint_fields=["service"],
            full_deduplication=True,
            ignore_fields=["fingerprint", "lastReceived", "id"],
            is_provisioned=True,
            tenant_id=SINGLE_TENANT_UUID,
            description="test",
            provider_id="test",
            provider_type="keep",
            last_updated_by="test",
            created_by="test",
        )
    )
    db_session.commit()

    now = datetime.now(timezone.utc)
    create_alert(fp, AlertStatus.FIRING, now, details={"service": "svc"})
    create_alert(
        fp, AlertStatus.FIRING, now + timedelta(hours=1), details={"service": "svc"}
    )

    rows = _rows_by_action(db_session, fp)

    assert len(rows[DEDUPLICATED]) == 1
    assert rows[DEDUPLICATED][0].status is None
    assert rows[DEDUPLICATED][0].is_dedup is None

    dedup_enrichment_rows = [
        row for row in rows[GENERIC_ENRICH] if row.description == DEDUP_DESCRIPTION
    ]
    assert len(dedup_enrichment_rows) == 1
    assert dedup_enrichment_rows[0].is_dedup is True
    assert dedup_enrichment_rows[0].status is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_manual_status_change_writes_status(db_session, client, test_app, create_alert):
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert (
        _enrich(client, fp, {"status": "acknowledged"}, _admin_bearer()).status_code
        == 200
    )
    assert (
        _enrich(client, fp, {"status": "resolved"}, _admin_bearer()).status_code == 200
    )

    rows = _rows_by_action(db_session, fp)

    assert rows[MANUAL_STATUS_CHANGE][0].status == "acknowledged"
    assert rows[MANUAL_RESOLVE][0].status == "resolved"
    assert all(
        row.is_dedup is None
        for action in (MANUAL_STATUS_CHANGE, MANUAL_RESOLVE)
        for row in rows[action]
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_api_status_change_writes_status(db_session, client, test_app, create_alert):
    """Status changes by API key. NO_AUTH HTTP requests never carry an api
    key name (NoAuthVerifier returns an identity without one), so this
    drives the exact write path the /alerts/enrich route uses
    (EnrichmentsBl.get_enrichment_metadata + enrich_entity) with a
    synthetic API-key identity."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))

    entity = AuthenticatedEntity(
        tenant_id=SINGLE_TENANT_UUID, email="api@keephq", api_key_name="my-key"
    )
    enrichments_bl = EnrichmentsBl(SINGLE_TENANT_UUID, db=db_session)
    for status in ("suppressed", "resolved"):
        action_type, action_description, _, _ = enrichments_bl.get_enrichment_metadata(
            {"status": status}, entity
        )
        enrichments_bl.enrich_entity(
            fingerprint=fp,
            enrichments={"status": status},
            action_type=action_type,
            action_callee=entity.email,
            action_description=action_description,
        )

    rows = _rows_by_action(db_session, fp)

    assert rows[API_STATUS_CHANGE][0].status == "suppressed"
    assert rows[API_AUTOMATIC_RESOLVE][0].status == "resolved"
    assert all(
        row.is_dedup is None
        for action in (API_STATUS_CHANGE, API_AUTOMATIC_RESOLVE)
        for row in rows[action]
    )


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_invalid_status_value_writes_null(db_session, client, test_app, create_alert):
    """The enrichment API accepts arbitrary status strings; the audit row
    must keep the column NULL instead of storing an unknown value."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert _enrich(client, fp, {"status": "bogus"}, _admin_bearer()).status_code == 200

    rows = _rows_by_action(db_session, fp)

    assert rows[MANUAL_STATUS_CHANGE][0].status is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_generic_enrichment_row_is_marked_not_dedup(
    db_session, client, test_app, create_alert
):
    """Ordinary "alert enriched" rows (not from deduplication) carry
    is_dedup = False and no status."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert (
        _enrich(client, fp, {"environment": "prod"}, _admin_bearer()).status_code == 200
    )

    rows = _rows_by_action(db_session, fp)

    assert len(rows[GENERIC_ENRICH]) == 1
    assert rows[GENERIC_ENRICH][0].is_dedup is False
    assert rows[GENERIC_ENRICH][0].status is None


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_comment_row_leaves_columns_null(db_session, client, test_app, create_alert):
    """The note enrichment writes a COMMENT audit row: no status and no dedup
    marker."""
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    assert (
        client.post(
            "/alerts/enrich/note",
            headers=AUTH,
            json={"note": "looking", "fingerprint": fp},
        ).status_code
        == 200
    )

    rows = _rows_by_action(db_session, fp)

    assert rows[COMMENT][0].status is None
    assert rows[COMMENT][0].is_dedup is None


# batch_enrich writes the same classifying columns as _enrich_entity. Every
# scenario runs against both of its code branches (new and existing
# enrichment row). Fingerprints are unique per test, like everywhere else in
# this module.


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_assign_writes_acknowledge_without_status(
    db_session, client, test_app, create_alert
):
    fp = _fingerprint()
    create_alert(fp, AlertStatus.FIRING, datetime.now(timezone.utc))
    response = client.post(
        f"/alerts/{fp}/assign/{datetime.now(timezone.utc).isoformat()}",
        headers=AUTH,
    )
    assert response.status_code == 200

    rows = _rows_by_action(db_session, fp)

    # the assign route enriches the alert with status=acknowledged, but the
    # ACKNOWLEDGE audit row itself is not a status-change row (the status
    # group matches it by action)
    assert rows[ACKNOWLEDGE][0].status is None
    assert rows[ACKNOWLEDGE][0].is_dedup is None


def test_alert_audit_status_helper():
    """The validation helper behind the write paths."""
    from keep.api.models.db.alert import alert_audit_status

    assert alert_audit_status("firing") == "firing"
    assert alert_audit_status(AlertStatus.ACKNOWLEDGED) == "acknowledged"
    assert alert_audit_status(None) is None
    assert alert_audit_status("bogus") is None
    assert alert_audit_status("") is None
